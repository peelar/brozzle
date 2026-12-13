// Geometry code recurses deeply, and wasm has no guard page. SolidCraft's own web build asks for the same stack.
fn main() {
    println!("cargo:rustc-link-arg=-zstack-size=8388608");
}
