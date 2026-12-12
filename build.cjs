const fs = require("node:fs");
const vm = require("node:vm");
const files = fs
  .readdirSync("src")
  .filter((p) => p.endsWith(".js"))
  .sort();
const modules = files.map((file) => {
  const text = fs.readFileSync("src/" + file, "utf8");
  for (const [, name] of text.matchAll(/require\(["']([^"']+)["']\)/g)) {
    if (
      name !== "obsidian" &&
      !(name.startsWith("./") && files.includes(name.slice(2) + ".js"))
    )
      throw Error("Unsupported import " + name);
  }
  return (
    JSON.stringify("./" + file.slice(0, -3)) +
    ": function(module,exports,require){\n" +
    text +
    "\n}"
  );
});
const output = `"use strict";
// VaultMind by hlonety. Generated from src/ by build.cjs
const factories = {${modules.join(",\n")}};
const cache = Object.create(null);
function load(id) {
  if(id==="obsidian") return require(id);
  if(!cache[id]) {
    const entry=cache[id]={exports:{}};
    factories[id](entry,entry.exports,load);
  }
  return cache[id].exports;
}
module.exports=load("./main");
`;
new vm.Script(output);
fs.writeFileSync("main.js", output);
console.log("VaultMind built:", files.join(", "));
