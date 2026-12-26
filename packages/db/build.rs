// `sqlx::migrate!` embeds the files in migrations/. Rebuild the crate when one is added or changed.
fn main() {
    println!("cargo:rerun-if-changed=migrations");
}
