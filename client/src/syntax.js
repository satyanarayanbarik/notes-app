import { Parser, Language } from "web-tree-sitter";

// Each language lists what the app can do with it.
// Adding a language later means adding one entry here and copying its .wasm file into public/.
export const LANGUAGE_REGISTRY = {
  typescript: {
    wasm: "/tree-sitter-typescript.wasm",
    bracketScan: true,
  },
  python: {
    wasm: "/tree-sitter-python.wasm",
  },
};

let parserReady = null;
const loaded = new Map(); // language -> Parser instance

async function initParser() {
  if (!parserReady) {
    parserReady = Parser.init({
      locateFile: (file) => `/${file}`,
    });
  }
  await parserReady;
}

// Loads the grammar the first time a language is needed, then reuses it
async function getParser(language) {
  const entry = LANGUAGE_REGISTRY[language];
  if (!entry) return null;
  if (!loaded.has(language)) {
    await initParser();
    const grammar = await Language.load(entry.wasm);
    const parser = new Parser();
    parser.setLanguage(grammar);
    loaded.set(language, parser);
  }
  return loaded.get(language);
}

const OPENERS = { "{": "}", "(": ")", "[": "]" };
const CLOSERS = { "}": "{", ")": "(", "]": "[" };

// Scans the text for unbalanced brackets, skipping strings and comments
function checkBrackets(code) {
  const stack = [];
  const problems = [];
  let line = 1;
  let column = 1;
  let i = 0;

  const advance = () => {
    if (code[i] === "\n") {
      line++;
      column = 1;
    } else {
      column++;
    }
    i++;
  };

  while (i < code.length) {
    const ch = code[i];
    const next = code[i + 1];

    if (ch === "/" && next === "/") {
      while (i < code.length && code[i] !== "\n") advance();
      continue;
    }

    if (ch === "/" && next === "*") {
      advance();
      advance();
      while (i < code.length && !(code[i] === "*" && code[i + 1] === "/")) advance();
      if (i < code.length) {
        advance();
        advance();
      }
      continue;
    }

    if (ch === '"' || ch === "'" || ch === "`") {
      const quote = ch;
      advance();
      while (i < code.length) {
        const c = code[i];
        if (c === "\\") {
          advance();
          if (i < code.length) advance();
          continue;
        }
        if (c === quote) break;
        if (c === "\n" && quote !== "`") break;
        advance();
      }
      if (code[i] === quote) advance();
      continue;
    }

    if (OPENERS[ch]) {
      stack.push({ char: ch, line, column, from: i });
    } else if (CLOSERS[ch]) {
      const top = stack[stack.length - 1];

      if (!top) {
        // Extra closer with nothing open: note it and keep scanning,
        // since it doesn't confuse anything that comes after it
        problems.push({
          line, column, from: i, to: i + 1,
          message: `Unexpected ${ch} with no matching ${CLOSERS[ch]}`,
        });
      } else if (top.char !== CLOSERS[ch]) {
        // A true mismatch: report the bracket left open and stop,
        // since everything after it is a result of the same mistake
        return [
          ...problems,
          {
            line: top.line,
            column: top.column,
            from: top.from,
            to: top.from + 1,
            message: `Unclosed ${top.char} (a ${ch} on line ${line} came before it was closed)`,
          },
        ];
      } else {
        stack.pop();
      }
    }
    advance();
  }

  for (const open of stack) {
    problems.push({
      line: open.line,
      column: open.column,
      from: open.from,
      to: open.from + 1,
      message: `Unclosed ${open.char} (opened here, never closed)`,
    });
  }

  return problems;
}
// Returns a list of { line, column, message } for the code, or null if the language has no checker
export async function checkSyntax(code, language) {
  const entry = LANGUAGE_REGISTRY[language];
  const parser = await getParser(language);
  if (!entry || !parser) return null;

  if (entry.bracketScan) {
    const bracketProblems = checkBrackets(code);
    if (bracketProblems.length) return bracketProblems;
  }

  const tree = parser.parse(code);
  const errors = [];

  const visit = (node) => {
    if (node.isError || node.isMissing) {
      errors.push({
        line: node.startPosition.row + 1,
        column: node.startPosition.column + 1,
        from: node.startIndex,
        to: Math.max(node.endIndex, node.startIndex + 1),
        message: node.isMissing
          ? `Missing ${node.type}`
          : `Unexpected code near "${code.slice(node.startIndex, node.endIndex).slice(0, 30)}"`,
      });
    }
    for (let j = 0; j < node.childCount; j++) visit(node.child(j));
  };
  visit(tree.rootNode);

  tree.delete();
  return errors;
}