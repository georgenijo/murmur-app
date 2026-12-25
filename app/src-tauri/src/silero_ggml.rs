//! The batch VAD's own Silero model, one window at a time, with the recurrent
//! state held by the caller.
//!
//! whisper.cpp's `whisper_vad_detect_speech` zeroes the LSTM state on every
//! call, and no released `whisper-rs-sys` (0.15.0 included) has the
//! `_no_reset` variant from whisper.cpp master. So this builds the same graph
//! from the public ggml functions whisper.cpp already links, and reads the same
//! `ggml-silero-v5.1.2.bin`. The kernels, weights and operation order are the
//! same, so the probabilities are bit-identical to the batch VAD's; the tests
//! compare them bit for bit, on a synthetic model in every test run. A
//! `whisper-rs` bump that changes the upstream graph fails those tests. Once a
//! release has `whisper_vad_detect_speech_no_reset`, it can replace this file.
//!
//! Each [`Silero`] owns its weights, graph and buffers. Nothing is shared with
//! `vad`'s cached context, so file, preview and meeting VAD (and an idle
//! unload) cannot touch a recording's state.
//!
//! The graph and tensor layout follow whisper.cpp 1.7.6 `src/whisper.cpp`
//! (`whisper_vad_build_graph`), MIT License, Copyright (c) 2023-2024 The ggml
//! authors.

use std::path::{Path, PathBuf};

use whisper_rs::whisper_rs_sys as sys;

use crate::vad_stream::{ScoreError, WindowScorer, STATE_LEN, WINDOW_SAMPLES};

const HIDDEN: usize = STATE_LEN / 2;
/// Weights (0.9 MB), graph and every intermediate tensor; under half is used.
const ARENA_BYTES: usize = 4 << 20;

const F16: sys::ggml_type = sys::ggml_type_GGML_TYPE_F16;
const F32: sys::ggml_type = sys::ggml_type_GGML_TYPE_F32;

const MAGIC: i32 = 0x6767_6d6c;
const MODEL_TYPE: &[u8] = b"silero-16k";
/// Version, window, context, then the layer sizes the graph below assumes.
const HPARAMS: [i32; 22] = [
    5, 1, 2, 512, 64, 4, 129, 128, 3, 128, 64, 3, 64, 64, 3, 64, 128, 3, 128, 128, 128, 1,
];
/// Every tensor in the file: name, type and shape.
const TENSORS: [(&str, sys::ggml_type, [i32; 3]); 15] = [
    ("_model.stft.forward_basis_buffer", F16, [256, 1, 258]),
    ("_model.encoder.0.reparam_conv.weight", F16, [3, 129, 128]),
    ("_model.encoder.0.reparam_conv.bias", F32, [128, 1, 1]),
    ("_model.encoder.1.reparam_conv.weight", F16, [3, 128, 64]),
    ("_model.encoder.1.reparam_conv.bias", F32, [64, 1, 1]),
    ("_model.encoder.2.reparam_conv.weight", F16, [3, 64, 64]),
    ("_model.encoder.2.reparam_conv.bias", F32, [64, 1, 1]),
    ("_model.encoder.3.reparam_conv.weight", F16, [3, 64, 128]),
    ("_model.encoder.3.reparam_conv.bias", F32, [128, 1, 1]),
    ("_model.decoder.rnn.weight_ih", F32, [128, 512, 1]),
    ("_model.decoder.rnn.weight_hh", F32, [128, 512, 1]),
    ("_model.decoder.rnn.bias_ih", F32, [512, 1, 1]),
    ("_model.decoder.rnn.bias_hh", F32, [512, 1, 1]),
    ("_model.decoder.decoder.2.weight", F16, [128, 1, 1]),
    ("_model.decoder.decoder.2.bias", F32, [1, 1, 1]),
];

fn tensor_bytes(kind: sys::ggml_type, shape: [i32; 3]) -> usize {
    let elements: usize = shape.iter().map(|&n| n as usize).product();
    elements * if kind == F16 { 2 } else { 4 }
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn bytes(&mut self, len: usize) -> Result<&'a [u8], String> {
        let (head, rest) = self
            .0
            .split_at_checked(len)
            .ok_or("speech model file is truncated")?;
        self.0 = rest;
        Ok(head)
    }

    fn int(&mut self) -> Result<i32, String> {
        let bytes = self.bytes(4)?.try_into().expect("four bytes were read");
        Ok(i32::from_le_bytes(bytes))
    }
}

/// The weights in [`TENSORS`] order. Anything but the exact expected layout is
/// an error: ggml aborts the process on a shape it does not like, so nothing
/// unchecked may reach it.
fn parse(file: &[u8]) -> Result<[&[u8]; TENSORS.len()], String> {
    let mut reader = Reader(file);
    let known = reader.int()? == MAGIC
        && reader.int()? == MODEL_TYPE.len() as i32
        && reader.bytes(MODEL_TYPE.len())? == MODEL_TYPE;
    if !known {
        return Err("not the expected speech model".into());
    }
    for expected in HPARAMS {
        if reader.int()? != expected {
            return Err("unexpected speech model layout".into());
        }
    }
    let mut weights: [Option<&[u8]>; TENSORS.len()] = [None; TENSORS.len()];
    while !reader.0.is_empty() {
        let (dims, name_len, kind) = (reader.int()?, reader.int()?, reader.int()?);
        let mut shape = [1_i32; 3];
        if !(0..=3).contains(&dims) || !(0..=64).contains(&name_len) {
            return Err("unexpected speech model tensor".into());
        }
        for size in &mut shape[..dims as usize] {
            *size = reader.int()?;
        }
        let name = reader.bytes(name_len as usize)?;
        let index = TENSORS
            .iter()
            .position(|(expected, expected_kind, expected_shape)| {
                expected.as_bytes() == name
                    && *expected_kind as i64 == i64::from(kind)
                    && *expected_shape == shape
            })
            .ok_or("unexpected speech model tensor")?;
        let data = reader.bytes(tensor_bytes(TENSORS[index].1, shape))?;
        if weights[index].replace(data).is_some() {
            return Err("duplicate speech model tensor".into());
        }
    }
    if weights.iter().any(Option::is_none) {
        return Err("speech model is missing a tensor".into());
    }
    Ok(weights.map(Option::unwrap_or_default))
}

/// Owns a ggml arena; everything allocated from it is freed with it.
struct Arena(*mut sys::ggml_context);

impl Drop for Arena {
    fn drop(&mut self) {
        // SAFETY: created by `ggml_init` and freed exactly once.
        unsafe { sys::ggml_free(self.0) }
    }
}

struct Silero {
    /// Keeps every pointer below alive.
    _arena: Arena,
    graph: *mut sys::ggml_cgraph,
    frame: *mut f32,
    hidden: *mut f32,
    cell: *mut f32,
    probability: *const f32,
    work: Vec<u8>,
    plan: sys::ggml_cplan,
}

// SAFETY: every pointer targets memory owned by this value (`_arena`, `work`)
// and is used only through `&mut self`; ggml CPU graphs have no thread affinity.
unsafe impl Send for Silero {}

impl Silero {
    fn load(path: &Path) -> Result<Self, String> {
        let file = std::fs::read(path).map_err(|error| error.to_string())?;
        Self::build(&parse(&file)?)
    }

    fn build(weights: &[&[u8]; TENSORS.len()]) -> Result<Self, String> {
        // SAFETY: tensor shapes are the constants above, which this graph is
        // written for; `parse` checked each weight's byte length against them;
        // and the arena is large enough for all of it (tested).
        unsafe {
            let ctx = sys::ggml_init(sys::ggml_init_params {
                mem_size: ARENA_BYTES,
                mem_buffer: std::ptr::null_mut(),
                no_alloc: false,
            });
            if ctx.is_null() {
                return Err("could not allocate the speech model".into());
            }
            let arena = Arena(ctx);

            let mut index = 0;
            let [stft_basis, enc0_w, enc0_b, enc1_w, enc1_b, enc2_w, enc2_b, enc3_w, enc3_b, ih_w, hh_w, ih_b, hh_b, out_w, out_b] =
                TENSORS.map(|(_, kind, [a, b, c])| {
                    let tensor = sys::ggml_new_tensor_3d(ctx, kind, a.into(), b.into(), c.into());
                    let data = weights[index];
                    index += 1;
                    std::ptr::copy_nonoverlapping(data.as_ptr(), (*tensor).data.cast(), data.len());
                    tensor
                });
            let hidden = sys::ggml_new_tensor_1d(ctx, F32, HIDDEN as i64);
            let cell = sys::ggml_new_tensor_1d(ctx, F32, HIDDEN as i64);
            let frame = sys::ggml_new_tensor_2d(ctx, F32, WINDOW_SAMPLES as i64, 1);
            let graph = sys::ggml_new_graph(ctx);

            // STFT magnitude.
            let padded = sys::ggml_pad_reflect_1d(ctx, frame, 64, 64);
            let stft = sys::ggml_conv_1d(ctx, stft_basis, padded, HIDDEN as i32, 0, 1);
            let (row, cutoff) = ((*stft).nb[1], (*stft_basis).ne[2] / 2);
            let real = sys::ggml_view_2d(ctx, stft, 4, cutoff, row, 0);
            let imaginary = sys::ggml_view_2d(ctx, stft, 4, cutoff, row, cutoff as usize * row);
            let mut cur = sys::ggml_sqrt(
                ctx,
                sys::ggml_add(
                    ctx,
                    sys::ggml_mul(ctx, real, real),
                    sys::ggml_mul(ctx, imaginary, imaginary),
                ),
            );

            // Encoder.
            for (weight, bias, stride) in [
                (enc0_w, enc0_b, 1),
                (enc1_w, enc1_b, 2),
                (enc2_w, enc2_b, 2),
                (enc3_w, enc3_b, 1),
            ] {
                cur = sys::ggml_conv_1d(ctx, weight, cur, stride, 1, 1);
                let bias = sys::ggml_reshape_3d(ctx, bias, 1, (*bias).ne[0], 1);
                cur = sys::ggml_relu(ctx, sys::ggml_add(ctx, cur, bias));
            }
            cur = sys::ggml_view_2d(ctx, cur, 1, HIDDEN as i64, (*cur).nb[1], 0);

            // LSTM step: reads `hidden` and `cell`, then writes them back.
            let from_input = sys::ggml_mul_mat(ctx, ih_w, sys::ggml_transpose(ctx, cur));
            let from_input = sys::ggml_add(ctx, from_input, ih_b);
            let from_hidden = sys::ggml_mul_mat(ctx, hh_w, hidden);
            let from_hidden = sys::ggml_add(ctx, from_hidden, hh_b);
            let gates = sys::ggml_add(ctx, from_input, from_hidden);
            let gate = |n: usize| {
                sys::ggml_view_1d(ctx, gates, HIDDEN as i64, n * HIDDEN * size_of::<f32>())
            };
            let input_gate = sys::ggml_sigmoid(ctx, gate(0));
            let forget_gate = sys::ggml_sigmoid(ctx, gate(1));
            let candidate = sys::ggml_tanh(ctx, gate(2));
            let output_gate = sys::ggml_sigmoid(ctx, gate(3));
            let next_cell = sys::ggml_add(
                ctx,
                sys::ggml_mul(ctx, forget_gate, cell),
                sys::ggml_mul(ctx, input_gate, candidate),
            );
            sys::ggml_build_forward_expand(graph, sys::ggml_cpy(ctx, next_cell, cell));
            let next_hidden = sys::ggml_mul(ctx, output_gate, sys::ggml_tanh(ctx, next_cell));
            sys::ggml_build_forward_expand(graph, sys::ggml_cpy(ctx, next_hidden, hidden));

            // Output.
            cur = sys::ggml_conv_1d(ctx, out_w, sys::ggml_relu(ctx, next_hidden), 1, 0, 1);
            let probability = sys::ggml_sigmoid(ctx, sys::ggml_add(ctx, cur, out_b));
            sys::ggml_build_forward_expand(graph, probability);

            let mut plan = sys::ggml_graph_plan(graph, 1, std::ptr::null_mut());
            let mut work = vec![0_u8; plan.work_size];
            plan.work_data = work.as_mut_ptr();
            Ok(Self {
                _arena: arena,
                graph,
                frame: (*frame).data.cast(),
                hidden: (*hidden).data.cast(),
                cell: (*cell).data.cast(),
                probability: (*probability).data.cast(),
                work,
                plan,
            })
        }
    }

    fn score(
        &mut self,
        window: &[f32; WINDOW_SAMPLES],
        state: &mut [f32; STATE_LEN],
    ) -> Result<f32, String> {
        debug_assert_eq!(self.work.len(), self.plan.work_size);
        let (hidden, cell) = state.split_at_mut(HIDDEN);
        // SAFETY: `frame` holds WINDOW_SAMPLES floats, `hidden` and `cell`
        // HIDDEN each, and `probability` one, all in the arena this value owns.
        unsafe {
            std::ptr::copy_nonoverlapping(window.as_ptr(), self.frame, WINDOW_SAMPLES);
            std::ptr::copy_nonoverlapping(hidden.as_ptr(), self.hidden, HIDDEN);
            std::ptr::copy_nonoverlapping(cell.as_ptr(), self.cell, HIDDEN);
            if sys::ggml_graph_compute(self.graph, &mut self.plan)
                != sys::ggml_status_GGML_STATUS_SUCCESS
            {
                return Err("speech model failed".into());
            }
            std::ptr::copy_nonoverlapping(self.hidden, hidden.as_mut_ptr(), HIDDEN);
            std::ptr::copy_nonoverlapping(self.cell, cell.as_mut_ptr(), HIDDEN);
            let probability = *self.probability;
            if probability.is_finite() {
                Ok(probability)
            } else {
                Err("speech model returned no finite probability".into())
            }
        }
    }
}

/// Scores one recording with its own [`Silero`], loaded for the first window
/// and freed with the recording's stream.
pub struct GgmlScorer {
    model_path: PathBuf,
    model: Option<Silero>,
}

impl GgmlScorer {
    pub fn new(model_path: PathBuf) -> Self {
        Self {
            model_path,
            model: None,
        }
    }
}

impl WindowScorer for GgmlScorer {
    fn score(
        &mut self,
        window: &[f32; WINDOW_SAMPLES],
        state: &mut [f32; STATE_LEN],
    ) -> Result<f32, ScoreError> {
        let model = match &mut self.model {
            Some(model) => model,
            None => self.model.insert(Silero::load(&self.model_path)?),
        };
        Ok(model.score(window, state)?)
    }
}

#[cfg(test)]
#[path = "silero_ggml_tests.rs"]
mod tests;
