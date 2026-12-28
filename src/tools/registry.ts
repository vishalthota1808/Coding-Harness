import type { ToolDefinition, ToolCall, ToolResult, ToolExecutionContext } from "../types.js";

export type Tool = {
  definition: ToolDefinition;
  execute: (args: Record<string, unknown>, ctx: ToolExecutionContext) => Promise<string>;
};

export class ToolRegistry {
    private tools = new Map<string, Tool>();

    register(tool: Tool) {
        this.tools.set(tool.definition.name, tool);
    }

    getDefinitions(): ToolDefinition[] {
        const toolDefinitions: ToolDefinition[] = [];
        this.tools.forEach((tool) => {
            toolDefinitions.push(tool.definition);
        });
        return toolDefinitions;
    }

    async execute(toolcall: ToolCall, ctx: ToolExecutionContext):Promise<ToolResult>{
        const reqTool = this.tools.get(toolcall.name);
        if(!reqTool){
            return {tool_call_id: toolcall.id, content: "Error:Tool is not available.Inspect all tools", is_error:true};
        }
        let parsedArgs: unknown = {};
        try{
            if(!(toolcall.arguments).trim()){
                parsedArgs = {};
            }
            else{
                parsedArgs = JSON.parse(toolcall.arguments);
            }
        }
        catch(err){
            const msg = err instanceof Error ? err.message : String(err);
            return {tool_call_id: toolcall.id, content: `Error: Invalid JSON arguments: ${msg}`, is_error:true};
        }
        
        if(typeof parsedArgs !== "object" || parsedArgs === null || Array.isArray(parsedArgs)){
            return {tool_call_id: toolcall.id, content: "Error: Tool arguments must be a JSON object.", is_error:true};
            
        }
        
        try{
            const output = await reqTool.execute(parsedArgs as Record<string, unknown>, ctx);
            return {tool_call_id: toolcall.id, content: output, is_error:false};
        }
        catch(err){
            const msg = err instanceof Error ? err.message : String(err);
            return {tool_call_id: toolcall.id, content: `Error: ${msg}`, is_error:true};
        }
    }
}
