import { Parser, Language } from "web-tree-sitter";

// Each language lists what the app can do with it.
// Adding a language later means adding one entry here and copying its .wasm file into public/.
export const LANGUAGE_REGISTRY = {
  typescript: {
    wasm: "/tree-sitter-typescript.wasm",
    bracketScan: {
      lineComments: ["//"],
      blockComments: [["/*", "*/"]],
      strings: ['"', "'", "`"],
      multilineStrings: ["`"], // only template literals span lines
    },
  },
  python: {
    wasm: "/tree-sitter-python.wasm",
    bracketScan: {
      lineComments: ["#"],
      strings: ['"', "'"],
      tripleQuotes: true, // """ and ''' strings can span lines
    },
    indentation: true,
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
function checkBrackets(code, rules) {
  const {
    lineComments = [],
    blockComments = [],
    strings = [],
    tripleQuotes = false,
    multilineStrings = [],
  } = rules;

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
  const startsWith = (s) => code.startsWith(s, i);
  const skip = (n) => {
    for (let k = 0; k < n && i < code.length; k++) advance();
  };

  while (i < code.length) {
    const ch = code[i];

    if (lineComments.some(startsWith)) {
      while (i < code.length && code[i] !== "\n") advance();
      continue;
    }

    const block = blockComments.find(([open]) => startsWith(open));
    if (block) {
      const [open, close] = block;
      skip(open.length);
      while (i < code.length && !startsWith(close)) advance();
      skip(close.length);
      continue;
    }

    if (strings.includes(ch)) {
      const triple = tripleQuotes && startsWith(ch.repeat(3));
      const quote = triple ? ch.repeat(3) : ch;
      skip(quote.length);
      while (i < code.length) {
        if (code[i] === "\\") {
          skip(2);
          continue;
        }
        if (startsWith(quote)) break;
        if (code[i] === "\n" && !triple && !multilineStrings.includes(ch)) break;
        advance();
      }
      if (startsWith(quote)) skip(quote.length);
      continue;
    }

    if (OPENERS[ch]) {
      stack.push({ char: ch, line, column, from: i });
    } else if (CLOSERS[ch]) {
      const top = stack[stack.length - 1];
      if (!top) {
        problems.push({
          line, column, from: i, to: i + 1,
          message: `Unexpected ${ch} with no matching ${CLOSERS[ch]}`,
        });
      } else if (top.char !== CLOSERS[ch]) {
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
function indentWidth(indent) {
  let w = 0;
  for (const ch of indent) w = ch === "\t" ? (Math.floor(w / 8) + 1) * 8 : w + 1;
  return w;
}

// Reads the code line by line and records what the indentation check needs
function scanPythonLines(code) {
  const lines = [];
  let depth = 0; // open brackets
  let triple = null; // open triple-quoted string, if any
  let backslash = false; // previous line ended with \
  let prevCode = null; // last physical line that had code
  let pos = 0;
  let lineNo = 0;

  while (pos <= code.length) {
    lineNo++;
    let eol = code.indexOf("\n", pos);
    if (eol === -1) eol = code.length;
    const end = eol > pos && code[eol - 1] === "\r" ? eol - 1 : eol;

    const continuation = depth > 0 || triple !== null || backslash;
    backslash = false;

    let j = pos;
    while (j < end && (code[j] === " " || code[j] === "\t")) j++;
    const indent = code.slice(pos, j);
    let hasCode = false;
    let lastCode = "";

    while (j < end) {
      const c = code[j];

      if (triple !== null) {
        if (c === "\\") {
          j += 2;
          continue;
        }
        if (code.startsWith(triple, j)) {
          j += 3;
          triple = null;
          continue;
        }
        j++;
        continue;
      }

      if (c === "#") break;

      if (c === '"' || c === "'") {
        hasCode = true;
        lastCode = c;
        const t = c.repeat(3);
        if (code.startsWith(t, j)) {
          triple = t;
          j += 3;
          continue;
        }
        j++;
        while (j < end && code[j] !== c) {
          if (code[j] === "\\") j++;
          j++;
        }
        j++;
        continue;
      }

      if (OPENERS[c]) depth++;
      else if (CLOSERS[c] && depth > 0) depth--;

      if (c === "\\" && j === end - 1) backslash = true;
      else if (c !== " " && c !== "\t") {
        hasCode = true;
        lastCode = c;
      }
      j++;
    }

    const info = {
      line: lineNo,
      start: pos,
      indent,
      width: indentWidth(indent),
      mixed: indent.includes(" ") && indent.includes("\t"),
      continuation,
      hasCode,
      endsWithColon: hasCode && lastCode === ":" && depth === 0,
      afterColon: !continuation && prevCode ? prevCode.endsWithColon : false,
      colonLine: prevCode ? prevCode.line : 0,
    };
    lines.push(info);
    if (hasCode) prevCode = info;

    pos = eol + 1;
    if (eol >= code.length) break;
  }
  return lines;
}

function indentProblem(l, message) {
  const hasIndent = l.indent.length > 0;
  return {
    line: l.line,
    column: 1,
    from: l.start,
    to: hasIndent ? l.start + l.indent.length : l.start + 1,
    message,
  };
}

// Reports the first indentation problem, since later ones usually follow from it
function checkIndentation(code) {
  const logical = scanPythonLines(code).filter((l) => !l.continuation && l.hasCode);
  if (!logical.length) return [];

  // The first line sets the starting level, so pasted fragments are not flagged
  const stack = [logical[0].width];

  for (let n = 0; n < logical.length; n++) {
    const cur = logical[n];

    if (cur.mixed) {
      return [indentProblem(cur, "Mixed tabs and spaces in the indentation (Python may reject this)")];
    }
    if (n === 0) continue;

    const top = stack[stack.length - 1];

    if (cur.afterColon) {
      if (cur.width > top) {
        stack.push(cur.width);
      } else {
        return [indentProblem(cur, `Expected an indented block after the ':' on line ${cur.colonLine}`)];
      }
    } else if (cur.width > top) {
      return [indentProblem(cur, "Unexpected indent")];
    } else if (cur.width < top) {
      if (cur.width < stack[0]) {
        // A fragment that started deeper than where it ends
        stack.length = 0;
        stack.push(cur.width);
      } else {
        while (stack.length && stack[stack.length - 1] > cur.width) stack.pop();
        if (stack[stack.length - 1] !== cur.width) {
          return [indentProblem(cur, "Indentation doesn't match any outer block")];
        }
      }
    }
  }
  return [];
}
// Returns a list of { line, column, message } for the code, or null if the language has no checker
export async function checkSyntax(code, language) {
  const entry = LANGUAGE_REGISTRY[language];
  const parser = await getParser(language);
  if (!entry || !parser) return null;

  if (entry.bracketScan) {
    const bracketProblems = checkBrackets(code, entry.bracketScan);
    if (bracketProblems.length) return bracketProblems;
  }
  if (entry.indentation) {
    const indentProblems = checkIndentation(code);
    if (indentProblems.length) return indentProblems;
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