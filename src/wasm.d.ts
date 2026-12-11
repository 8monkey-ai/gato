// The code imports WebAssembly files only with `{ type: "file" }`, which gives the path of the file.
declare module "*.wasm" {
  const path: string;
  export default path;
}
