// This entry point builds inside the pinned upstream ccusage workspace.
mod cli;

use std::process::ExitCode;

use ccusage_cli::Command;
use ccusage_core::{Result, cli_error, pricing};

#[cfg(all(target_os = "linux", target_env = "musl"))]
#[global_allocator]
static GLOBAL_ALLOCATOR: mimalloc::MiMalloc = mimalloc::MiMalloc;

fn main() -> Result<ExitCode> {
    pricing::set_embedded_snapshots(pricing::EmbeddedSnapshots {
        litellm_sources: ccusage_pricing_snapshots::LITELLM_SOURCES,
        models_dev_catalog_rules: ccusage_pricing_snapshots::MODELS_DEV_CATALOG_RULES,
        pricing_table: ccusage_pricing_snapshots::PRICING_TABLE,
        models_dev_table: ccusage_pricing_snapshots::MODELS_DEV_TABLE,
    });

    let command = match cli::parse() {
        Ok(Some(command)) => command,
        Ok(None) => return Ok(ExitCode::SUCCESS),
        Err(status) => return Ok(status),
    };
    match command {
        Command::All(args) if args.shared.json && args.shared.offline => {
            ccusage_adapter_all::run(args)?;
            Ok(ExitCode::SUCCESS)
        }
        _ => Err(cli_error("The Paseo scanner accepts unified offline JSON reports")),
    }
}
