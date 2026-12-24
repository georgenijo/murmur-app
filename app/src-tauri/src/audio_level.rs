//! Audio level rounding for the webview level events.

/// Round an audio level to 5 significant bits (within 1.6%) for a level event.
///
/// Tauri delivers each event by evaluating a script with the payload inlined,
/// and WebKit retains every distinct script (~1.2 KB each) for the life of the
/// page. Raw levels arrive tens of times a second and never repeat, so days of
/// dictation grew each webview by tens of MB. Rounded levels repeat.
pub fn quantize_level(level: f32) -> f32 {
    /// About -84 dBFS; anything quieter is silence to every consumer.
    const SILENCE: f32 = 1.0 / 16_384.0;
    const DROPPED_BITS: u32 = 18;
    if !level.is_finite() || level < SILENCE {
        return 0.0;
    }
    let half = 1 << (DROPPED_BITS - 1);
    f32::from_bits(((level.min(1.0).to_bits() + half) >> DROPPED_BITS) << DROPPED_BITS)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quantized_levels_are_close_and_few() {
        let mut distinct = std::collections::HashSet::new();
        for step in 0..=1_000_000_u32 {
            let level = step as f32 / 1_000_000.0;
            let rounded = quantize_level(level);
            distinct.insert(rounded.to_bits());
            if level >= 0.001 {
                assert!(
                    (rounded - level).abs() <= level * 0.016,
                    "{level} -> {rounded}"
                );
            }
        }
        assert!(distinct.len() <= 450, "{} distinct levels", distinct.len());
    }

    #[test]
    fn quantized_levels_keep_silence_and_clamp_bad_input() {
        assert_eq!(quantize_level(0.0), 0.0);
        assert_eq!(quantize_level(0.000_01), 0.0);
        assert_eq!(quantize_level(f32::NAN), 0.0);
        assert_eq!(quantize_level(-1.0), 0.0);
        assert_eq!(quantize_level(1.0), 1.0);
        assert_eq!(quantize_level(3.0), 1.0);
    }
}
