import "dotenv/config";
import { runAgentTurn } from "./agent.js";
import { ToolRegistry } from "./tools/registry.js";
import { listFilesTool } from "./tools/list_files.js";
import { searchTextTool } from "./tools/search_text.js";
import { readFileTool } from "./tools/read_file.js";
import { writeFileTool } from "./tools/write_file.js";
import { editFileTool } from "./tools/edit_file.js";
import { runCommandTool } from "./tools/run_command.js";
import { FileStateTracker } from "./file_state.js";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import type { Message, ToolExecutionContext } from "./types.js";


const TerminalInterface = readline.createInterface({ input, output });
let messages: Message[] = [];


const closeSignal: AbortController = new AbortController();
TerminalInterface.on("close", () => closeSignal.abort()); //when the user exits from the terminal[Ctrl+D], then a signal propagates. And all the processes listening to this signal responds accordingly


const registry = new ToolRegistry();
registry.register(listFilesTool);
registry.register(searchTextTool);
registry.register(readFileTool);
registry.register(writeFileTool);
registry.register(editFileTool);
registry.register(runCommandTool);

const fileState = new FileStateTracker();

export const ctx:ToolExecutionContext = {
  workspaceRoot: process.cwd(),
  signal:closeSignal.signal,
  fileState,
}

try {
  while (true) {
    const userInput = (await TerminalInterface.question("You: ", {signal: closeSignal.signal})).trim();
    if (!userInput) continue;
    if (userInput == "/exit") break;
    if (userInput === "/undo") {
      try {
        const { restored, deleted } = await fileState.undoLastTurn();
        if (restored.length > 0) console.log(`Restored: ${restored.join(", ")}`);
        if (deleted.length > 0) console.log(`Deleted: ${deleted.join(", ")}`);
      } catch (err) {
        console.log(err instanceof Error ? err.message : String(err));
      }
      continue;
    }
    messages.push({ role: "user", content: userInput });
    fileState.beginTurn();
    try {
      const result = await runAgentTurn({
        messages,
        registry,
        ctx,
        onText: (text) => process.stdout.write(text),
        onToolCall: (call) =>
          console.log(`\n[tool] ${call.name} ${call.arguments}`),
      });
      if (result.stop_reason === "max_tokens") {
        console.log("\n[stopped: max_tokens reached]");
      } else if (result.stop_reason === "max_steps") {
        console.log(`\n[stopped: reached max steps (${result.steps})]`);
      }
      console.log("\ninput tokens: ", result.usage.input_tokens);
      console.log("output tokens: ", result.usage.output_tokens);
    } catch (err) {
      console.log("Error with API call", err);
      if (messages.at(-1)?.role === "user") {
        messages.pop();
      }
    } finally {
      fileState.commitTurn();
    }
  }
} catch (err) {
    if(err instanceof Error && err.name == "AbortError"){
        console.log("Terminal Closed");
    }
    else{
        console.log("Error: ", err);
    }
} finally {
  TerminalInterface.close();
}
