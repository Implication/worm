FROM scratch
COPY spin.toml ./spin.toml
COPY target/wasm32-wasip2/release/worm_lab_spin.wasm ./target/wasm32-wasip2/release/worm_lab_spin.wasm
