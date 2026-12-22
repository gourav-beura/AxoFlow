import assert from "node:assert/strict";
import { test } from "node:test";
import { realClippyToml, runCargo, writeProbe } from "./cargo.mjs";
import { withTempDir } from "./temp.mjs";

// One function per kind of input or output the core must not do.
const IO_SOURCE = `
pub fn read_file() -> Option<String> { std::fs::read_to_string("x.txt").ok() }
pub fn run_process() -> bool { std::process::Command::new("ls").status().is_ok() }
pub fn connect() -> bool { std::net::TcpStream::connect("127.0.0.1:9").is_ok() }
pub fn environment() -> Option<String> { std::env::var("HOME").ok() }
pub fn clock() -> bool { std::time::SystemTime::now().elapsed().is_ok() }
`;

const CALLS = [
  "std::fs::read_to_string",
  "std::process::Command::new",
  "std::net::TcpStream::connect",
  "std::env::var",
  "std::time::SystemTime::now",
];

test("the core fails clippy on a file read, a process, a network connection, an environment variable and the clock", () => {
  withTempDir((dir) => {
    const manifest = writeProbe(dir, { source: IO_SOURCE, clippyToml: realClippyToml() });
    const result = runCargo(["clippy"], manifest, ["-D", "warnings"]);
    assert.equal(result.ok, false);
    assert.match(result.output, /the core does no input or output/);
    for (const call of CALLS) assert.ok(result.output.includes(call), `expected ${call} to be reported`);
  });
});

// Calls the core must not make that the first list does not cover: other file system calls, sockets bound
// or connected by another route, every environment read, the monotonic clock, and process control.
const MORE_IO_SOURCE = `
pub fn create_file() -> bool { std::fs::File::create("x.txt").is_ok() }
pub fn open_options() -> bool { std::fs::OpenOptions::new().read(true).open("x.txt").is_ok() }
pub fn remove_file() -> bool { std::fs::remove_file("x.txt").is_ok() }
pub fn remove_tree() -> bool { std::fs::remove_dir_all("x").is_ok() }
pub fn make_dirs() -> bool { std::fs::create_dir_all("x").is_ok() }
pub fn copy_file() -> bool { std::fs::copy("a", "b").is_ok() }
pub fn list_dir() -> bool { std::fs::read_dir("x").is_ok() }
pub fn path_exists() -> bool { std::path::Path::new("x").exists() }
pub fn tcp_bind() -> bool { std::net::TcpListener::bind("127.0.0.1:0").is_ok() }
pub fn udp_bind() -> bool { std::net::UdpSocket::bind("127.0.0.1:0").is_ok() }
pub fn udp_connect() -> bool { std::net::UdpSocket::bind("127.0.0.1:0").and_then(|socket| socket.connect("127.0.0.1:9")).is_ok() }
pub fn all_env() -> bool { std::env::vars().next().is_some() }
pub fn env_os() -> bool { std::env::var_os("HOME").is_some() }
pub fn monotonic_clock() -> bool { std::time::Instant::now().elapsed().as_nanos() > 0 }
pub fn spawn_process() -> bool { std::process::Command::new("ls").spawn().is_ok() }
pub fn stop_process() -> ! { std::process::exit(0) }
`;

const MORE_CALLS = [
  "std::fs::File::create",
  "std::fs::OpenOptions::open",
  "std::fs::remove_file",
  "std::fs::remove_dir_all",
  "std::fs::create_dir_all",
  "std::fs::copy",
  "std::fs::read_dir",
  "std::path::Path::exists",
  "std::net::TcpListener::bind",
  "std::net::UdpSocket::bind",
  "std::net::UdpSocket::connect",
  "std::env::vars",
  "std::env::var_os",
  "std::time::Instant::now",
  "std::process::Command::spawn",
  "std::process::exit",
];

test("the core fails clippy on every file, socket, environment, clock and process call the list names", () => {
  withTempDir((dir) => {
    const manifest = writeProbe(dir, { source: MORE_IO_SOURCE, clippyToml: realClippyToml() });
    const result = runCargo(["clippy"], manifest, ["-D", "warnings"]);
    assert.equal(result.ok, false);
    for (const call of MORE_CALLS) assert.ok(result.output.includes(call), `expected ${call} to be reported`);
  });
});

test("the core passes clippy when it does no input or output", () => {
  withTempDir((dir) => {
    const manifest = writeProbe(dir, {
      source: "pub fn add(a: i64, b: i64) -> i64 { a + b }\n",
      clippyToml: realClippyToml(),
    });
    const result = runCargo(["clippy"], manifest, ["-D", "warnings"]);
    assert.equal(result.ok, true, result.output);
  });
});

test("a crate without a clippy.toml may read files, so the core's limit does not leak to adapters", () => {
  withTempDir((dir) => {
    const manifest = writeProbe(dir, { source: IO_SOURCE });
    const result = runCargo(["clippy"], manifest, ["-D", "warnings"]);
    assert.equal(result.ok, true, result.output);
  });
});
