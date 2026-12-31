//! GPU and Neural Engine counters from IOReport, the library behind
//! `powermetrics`, without root.
//!
//! They cover the whole Mac, so the caller subtracts an idle stretch. On macOS 27
//! the CPU and Neural Engine energy channels exist but always read zero for an
//! ordinary process, so they are not read here. IOReport is private API: this
//! stays in the example and is never linked into the app.

use ui_lib::pipeline_comparison::{HardwareMeter, HardwareUse};

#[cfg(target_os = "macos")]
pub struct SystemCounters([Option<ioreport::Group>; 2]);

#[cfg(target_os = "macos")]
impl SystemCounters {
    pub fn new() -> Self {
        Self(["Energy Model", "AMC Stats"].map(ioreport::Group::open))
    }
}

#[cfg(target_os = "macos")]
impl HardwareMeter for SystemCounters {
    fn start(&mut self) {
        for group in self.0.iter_mut().flatten() {
            group.start();
        }
    }

    fn stop(&mut self) -> Option<HardwareUse> {
        let mut used = HardwareUse::default();
        for group in self.0.iter_mut().flatten() {
            for (name, unit, value) in group.stop()? {
                let (total, scale) = match (name.as_str(), unit.as_str()) {
                    ("GPU Energy", "nJ") => (&mut used.gpu_energy_mj, 1e6),
                    ("GPU Energy", "uJ") => (&mut used.gpu_energy_mj, 1e3),
                    ("GPU Energy", "mJ") => (&mut used.gpu_energy_mj, 1.0),
                    ("GFX DCS RD" | "GFX DCS WR", "B") => (&mut used.gpu_memory_traffic_mb, 1e6),
                    ("ANE DCS RD" | "ANE DCS WR", "B") => {
                        (&mut used.neural_engine_memory_traffic_mb, 1e6)
                    }
                    _ => continue,
                };
                *total.get_or_insert(0.0) += value / scale;
            }
        }
        Some(used)
    }
}

#[cfg(not(target_os = "macos"))]
pub struct SystemCounters;

#[cfg(not(target_os = "macos"))]
impl SystemCounters {
    pub fn new() -> Self {
        Self
    }
}

#[cfg(not(target_os = "macos"))]
impl HardwareMeter for SystemCounters {
    fn start(&mut self) {}

    fn stop(&mut self) -> Option<HardwareUse> {
        None
    }
}

#[cfg(target_os = "macos")]
mod ioreport {
    use core_foundation::array::{CFArray, CFArrayRef};
    use core_foundation::base::{CFType, CFTypeRef, TCFType};
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef, CFMutableDictionaryRef};
    use core_foundation::string::{CFString, CFStringRef};
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    #[link(name = "IOReport", kind = "dylib")]
    extern "C" {
        fn IOReportCopyChannelsInGroup(
            group: CFStringRef,
            subgroup: CFStringRef,
            a: u64,
            b: u64,
            c: u64,
        ) -> CFMutableDictionaryRef;
        fn IOReportCreateSubscription(
            allocator: *const c_void,
            channels: CFMutableDictionaryRef,
            subscribed: *mut CFMutableDictionaryRef,
            id: u64,
            options: CFTypeRef,
        ) -> CFTypeRef;
        fn IOReportCreateSamples(
            subscription: CFTypeRef,
            channels: CFMutableDictionaryRef,
            options: CFTypeRef,
        ) -> CFDictionaryRef;
        fn IOReportCreateSamplesDelta(
            before: CFDictionaryRef,
            after: CFDictionaryRef,
            options: CFTypeRef,
        ) -> CFDictionaryRef;
        fn IOReportChannelGetChannelName(channel: CFDictionaryRef) -> CFStringRef;
        fn IOReportChannelGetUnitLabel(channel: CFDictionaryRef) -> CFStringRef;
        fn IOReportSimpleGetIntegerValue(channel: CFDictionaryRef, index: i32) -> i64;
    }

    type Sample = CFDictionary<CFString, CFType>;

    pub struct Group {
        subscription: CFType,
        channels: CFType,
        started: Option<Sample>,
    }

    impl Group {
        pub fn open(name: &'static str) -> Option<Self> {
            let group = CFString::from_static_string(name);
            // SAFETY: both functions follow the Create/Copy rule, so each non-null
            // result is owned here. `subscribed` is a live out-pointer.
            unsafe {
                let wanted =
                    IOReportCopyChannelsInGroup(group.as_concrete_TypeRef(), null(), 0, 0, 0);
                if wanted.is_null() {
                    return None;
                }
                let wanted = CFType::wrap_under_create_rule(wanted as CFTypeRef);
                let mut subscribed: CFMutableDictionaryRef = null_mut();
                let subscription = IOReportCreateSubscription(
                    null(),
                    wanted.as_CFTypeRef() as CFMutableDictionaryRef,
                    &mut subscribed,
                    0,
                    null(),
                );
                if subscription.is_null() || subscribed.is_null() {
                    return None;
                }
                Some(Self {
                    subscription: CFType::wrap_under_create_rule(subscription),
                    // Retained, not adopted: whether the caller owns the out value
                    // is undocumented, and one leaked dictionary per run is safe.
                    channels: CFType::wrap_under_get_rule(subscribed as CFTypeRef),
                    started: None,
                })
            }
        }

        fn sample(&self) -> Option<Sample> {
            // SAFETY: both arguments are live and came from the subscription.
            unsafe {
                let sample = IOReportCreateSamples(
                    self.subscription.as_CFTypeRef(),
                    self.channels.as_CFTypeRef() as CFMutableDictionaryRef,
                    null(),
                );
                (!sample.is_null()).then(|| Sample::wrap_under_create_rule(sample))
            }
        }

        pub fn start(&mut self) {
            self.started = self.sample();
        }

        /// Name, unit and growth of every channel since `start`.
        pub fn stop(&mut self) -> Option<Vec<(String, String, f64)>> {
            let before = self.started.take()?;
            let after = self.sample()?;
            // SAFETY: both samples are live and from the same subscription.
            let delta = unsafe {
                let delta = IOReportCreateSamplesDelta(
                    before.as_concrete_TypeRef(),
                    after.as_concrete_TypeRef(),
                    null(),
                );
                if delta.is_null() {
                    return None;
                }
                Sample::wrap_under_create_rule(delta)
            };
            let key = CFString::from_static_string("IOReportChannels");
            let channels = delta.find(&key)?;
            // SAFETY: a delta holds an array of channel dictionaries under this key.
            let channels: CFArray<CFType> =
                unsafe { CFArray::wrap_under_get_rule(channels.as_CFTypeRef() as CFArrayRef) };
            let readings = channels.iter().filter_map(|channel| {
                let channel = channel.as_CFTypeRef() as CFDictionaryRef;
                // SAFETY: `channel` is a live channel dictionary, and the getters
                // return borrowed strings.
                unsafe {
                    let name = IOReportChannelGetChannelName(channel);
                    let unit = IOReportChannelGetUnitLabel(channel);
                    if name.is_null() || unit.is_null() {
                        return None;
                    }
                    Some((
                        CFString::wrap_under_get_rule(name).to_string(),
                        CFString::wrap_under_get_rule(unit)
                            .to_string()
                            .trim()
                            .to_string(),
                        IOReportSimpleGetIntegerValue(channel, 0) as f64,
                    ))
                }
            });
            Some(readings.collect())
        }
    }
}
