import path from "node:path";
import fs from "node:fs/promises";
export async function resolveSafePath(
  workspaceRoot: string,
  requestedPath: string,
):Promise<string> {
    if(requestedPath.includes("\0")){
        throw new Error("Invalid Requested Path");
    }
  //Very imp security aspect. [Symlinks] these can be shortcuts which appear to be inside the workspace root according to the path string but they point a completely different folder. So fs.realpath() returns the actual location it points;
  const root = await fs.realpath(workspaceRoot);
    let resolvedRequestPath : string = "";
  try{
      resolvedRequestPath = await fs.realpath(
        path.resolve(root, requestedPath),
      );
  }
  catch(err){
    if(err instanceof Error && (err as NodeJS.ErrnoException).code === "ENOENT"){ //this error arises if the path doesnt exist.[Path to create a new fiel]
        let current = path.resolve(root, requestedPath);
        let missing : string[]= [];
        //we try to move up until we reach a known path and then accepts it.
        while(true){
            try{
                const realBase = await fs.realpath(current);
                resolvedRequestPath = path.join(realBase, ...missing.reverse());
                break;
            }
            catch(err){
                if((err as NodeJS.ErrnoException).code !== "ENOENT"){
                    throw err;
                }
                let isSymlink = false;
                try{
                    const lstat = await fs.lstat(current);
                    isSymlink = lstat.isSymbolicLink();
                }
                catch(lstatErr){
                    if((lstatErr as NodeJS.ErrnoException).code !== "ENOENT"){
                        throw lstatErr;
                    }
                }
                if(isSymlink){
                    throw new Error("Invalid/Restricted path: dangling symlink");
                }
                const parent = path.dirname(current);
                if(parent === current) throw err; // we have reached root "/".
                missing.push(path.basename(current));
                current = parent;
            }
        }
    }
    else{
        throw err;
    }
  }

  //now compare them if its actually permitted
  const relativePath = path.relative(root, resolvedRequestPath); //it returns the way to reach from root to requested path.
  if (
    relativePath === ".." ||
    relativePath.startsWith(".." + path.sep) ||
    path.isAbsolute(relativePath)
  ) {
    throw new Error("Invalid/Restricted path");
  }
  return resolvedRequestPath;
}
