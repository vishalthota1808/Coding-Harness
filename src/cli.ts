import "dotenv/config";
import { streamChat } from "./llm.js";
import readline from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import type { Message, ToolExecutionContext } from "./types.js";


const TerminalInterface = readline.createInterface({ input, output });
let messages: Message[] = [];


const closeSignal: AbortController = new AbortController();
TerminalInterface.on("close", () => closeSignal.abort()); //when the user exits from the terminal[Ctrl+D], then a signal propagates. And all the processes listening to this signal responds accordingly


export const ctx:ToolExecutionContext = {
  workspaceRoot: process.cwd(),
  signal:closeSignal.signal
  
}

try {
  while (true) {
    const userInput = (await TerminalInterface.question("You: ", {signal: closeSignal.signal})).trim();
    if (!userInput) continue;
    if (userInput == "/exit") break;
    messages.push({ role: "user", content: userInput });
    try {
      const response = await streamChat(
        messages,
        undefined,
        (text) => process.stdout.write(text),
        closeSignal.signal,
      );
      console.log("\ninput tokens: ", response.usage.input_tokens);
      console.log("\noutput tokens: ", response.usage.output_tokens);
      messages.push({ role: "assistant", content: response.content });
    } catch (err) {
      console.log("Error with API call", err);
      messages.pop();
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
