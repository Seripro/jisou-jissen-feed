import process from "node:process";
import { runSyncCommand } from "./command";

process.exitCode = await runSyncCommand(process.argv.slice(2), process.env);
