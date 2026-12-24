//! The tools server: the MCP endpoint that agent loops call to take one step at a time, the step runner that runs a
//! station and reports it through the core's rules, the stand-in stations, and the commands. It is an app: it connects
//! `axoflow-pipeline` (the rules) and `axoflow-db` (the store). See `docs/adr/0036-job-leases.md` and
//! `docs/adr/0037-tools-server-and-grpc.md`.

pub mod access;
pub mod answers;
pub mod commands;
pub mod dashboard;
pub mod files;
pub mod http;
pub mod profile;
pub mod resume;
pub mod runner;
pub mod server;
pub mod settings;
pub mod stations;
pub mod test_jobs;
pub mod tools;
mod writes;
