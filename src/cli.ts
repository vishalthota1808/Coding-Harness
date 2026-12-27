import "dotenv/config";
import { streamChat } from "./llm.js";


const response = await streamChat([{role: "user", content: "How powerfull LLM are you, tell me about you."}], undefined, (text) => process.stdout.write(text));
console.log(response);