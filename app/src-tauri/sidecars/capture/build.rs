use std::path::PathBuf;

/// (binary name, Info.plist template) pairs. Both executables come from one
/// package build; each receives its own embedded Info.plist.
const EXECUTABLES: [(&str, &str); 2] = [
    ("murmur-capture-helper", "Info.plist"),
    ("murmur-capture-worker", "WorkerInfo.plist"),
];

fn main() {
    println!("cargo:rerun-if-changed=Info.plist");
    println!("cargo:rerun-if-changed=WorkerInfo.plist");
    println!("cargo:rerun-if-env-changed=MURMUR_APP_VERSION");
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        let manifest_dir = PathBuf::from(
            std::env::var_os("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR is set"),
        );
        let out_dir = PathBuf::from(std::env::var_os("OUT_DIR").expect("OUT_DIR is set"));
        let version = std::env::var("MURMUR_APP_VERSION")
            .unwrap_or_else(|_| std::env::var("CARGO_PKG_VERSION").unwrap());
        for (binary, template) in EXECUTABLES {
            let payload = std::fs::read_to_string(manifest_dir.join(template))
                .expect("capture executable Info.plist template is readable")
                .replace("__MURMUR_VERSION__", &version);
            let output = out_dir.join(format!("{binary}-Info.plist"));
            std::fs::write(&output, payload)
                .expect("generated capture executable Info.plist is writable");
            println!(
                "cargo:rustc-link-arg-bin={binary}=-Wl,-sectcreate,__TEXT,__info_plist,{}",
                output.display()
            );
        }
    }
}
