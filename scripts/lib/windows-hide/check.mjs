/**
 * Static guard for console windows on Windows.
 *
 * A process with no console of its own (the Electron desktop, a detached
 * frontend, a runtime owner started by a service or a scheduled task) that
 * starts a console programme without `windowsHide: true` makes Windows open a
 * new, visible console window for it. `windowsHide` is ignored on POSIX, so
 * setting it everywhere changes nothing there.
 *
 * This checker finds every call of a `node:child_process` spawn function
 * (`spawn`, `spawnSync`, `exec`, `execSync`, `execFile`, `execFileSync`,
 * `fork`, including promisified aliases, inline `promisify(execFile)(…)` calls
 * and namespace calls) and fails when
 * none of its option arguments visibly sets `windowsHide` to the literal
 * `true` (`false`, a platform test or a variable needs a marker). It follows
 * option objects through local variables, spreads, conditional branches,
 * later `x.windowsHide = true` assignments and local helper functions' return
 * values.
 * A child_process function used as a value rather than called (an injected
 * default, say) is reported too, since its eventual call cannot be checked.
 *
 * A site that must not set the flag (POSIX only, or deliberately keeping the
 * caller's console) carries a marker comment with its reason on the line
 * before the statement, or inside the statement up to the call's own line:
 *
 *   // windows-hide-exempt: POSIX only (launchctl)
 *
 * One marker exempts one call: the call containing it, else the call it
 * trails on the same line, else the next call after it.
 */
import ts from 'typescript';

export const MARKER = 'windows-hide-exempt:';

export const SPAWN_FUNCTIONS = new Set([
  'spawn',
  'spawnSync',
  'exec',
  'execSync',
  'execFile',
  'execFileSync',
  'fork',
]);

const CHILD_PROCESS_MODULES = new Set(['node:child_process', 'child_process']);

/** @param {string} fileName */
function scriptKind(fileName) {
  if (fileName.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (/\.(?:c|m)?js$/.test(fileName)) return ts.ScriptKind.JS;
  return ts.ScriptKind.TS;
}

/** @param {ts.Expression} node */
function unwrap(node) {
  let current = node;
  for (;;) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isAwaitExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

/** @param {ts.Node} node */
function isModuleSpecifier(node) {
  return ts.isStringLiteralLike(node) && CHILD_PROCESS_MODULES.has(node.text);
}

/** `await import('node:child_process')` or `require('node:child_process')`. */
function isChildProcessLoad(expression) {
  const inner = unwrap(expression);
  if (!ts.isCallExpression(inner)) return false;
  const [first] = inner.arguments;
  if (!first || !isModuleSpecifier(first)) return false;
  return (
    inner.expression.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(inner.expression) && inner.expression.text === 'require')
  );
}

/** @param {ts.Node} callee */
function isPromisify(callee) {
  if (ts.isIdentifier(callee)) return callee.text === 'promisify';
  return ts.isPropertyAccessExpression(callee) && callee.name.text === 'promisify';
}

/** Whether a condition visibly tests for Windows (`'win32'`, `windows`). */
function mentionsWindows(node) {
  return /win32|windows/i.test(node.getText());
}

/** `a ?? b` or `a || b`, the shape of an injected spawn with a default. */
function isFallback(node) {
  return (
    ts.isBinaryExpression(node) &&
    (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken ||
      node.operatorToken.kind === ts.SyntaxKind.BarBarToken)
  );
}

/** @param {ts.Expression} node */
function isLiteralTrue(node) {
  return unwrap(node).kind === ts.SyntaxKind.TrueKeyword;
}

/** @param {ts.Node} node */
function isFunction(node) {
  return ts.isArrowFunction(node) || ts.isFunctionExpression(node);
}

/**
 * Checks one source text. Returns problems as `{ line, column, message }`,
 * with 1-based line and column.
 *
 * @param {string} fileName
 * @param {string} text
 */
export function checkSource(name, text) {
  // The compiler host matches names with forward slashes only.
  const fileName = name.split('\\').join('/');
  const source = ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(fileName),
  );
  const program = ts.createProgram({
    rootNames: [fileName],
    options: { noLib: true, noResolve: true, allowJs: true, noEmit: true, types: [] },
    host: {
      getSourceFile: (name) => (name === fileName ? source : undefined),
      getDefaultLibFileName: () => 'lib.d.ts',
      writeFile: () => {},
      getCurrentDirectory: () => '',
      getCanonicalFileName: (name) => name,
      useCaseSensitiveFileNames: () => true,
      getNewLine: () => '\n',
      fileExists: (name) => name === fileName,
      readFile: () => undefined,
      directoryExists: () => false,
      getDirectories: () => [],
    },
  });
  const checker = program.getTypeChecker();
  // Imported names stay alias symbols (nothing is resolved), which is the
  // identity wanted here.
  const symbolAt = (node) => {
    const parent = node.parent;
    if (parent && ts.isShorthandPropertyAssignment(parent) && parent.name === node) {
      return checker.getShorthandAssignmentValueSymbol(parent);
    }
    if (parent && ts.isExportSpecifier(parent)) {
      return checker.getExportSpecifierLocalTargetSymbol(parent);
    }
    return checker.getSymbolAtLocation(node);
  };

  /** Symbols naming one spawn function: symbol -> function name. */
  const direct = new Map();
  /** Symbols naming the whole module. */
  const namespaces = new Set();

  const bindDestructuring = (pattern) => {
    for (const element of pattern.elements) {
      if (!ts.isBindingElement(element) || !ts.isIdentifier(element.name)) continue;
      const imported = element.propertyName ?? element.name;
      if (!ts.isIdentifier(imported) && !ts.isStringLiteral(imported)) continue;
      if (!SPAWN_FUNCTIONS.has(imported.text)) continue;
      const symbol = symbolAt(element.name);
      if (symbol) direct.set(symbol, imported.text);
    }
  };

  const collectBindings = (node) => {
    if (
      ts.isImportDeclaration(node) &&
      isModuleSpecifier(node.moduleSpecifier) &&
      node.importClause &&
      !node.importClause.isTypeOnly
    ) {
      const clause = node.importClause;
      if (clause.name) {
        const symbol = symbolAt(clause.name);
        if (symbol) namespaces.add(symbol);
      }
      const bindings = clause.namedBindings;
      if (bindings && ts.isNamespaceImport(bindings)) {
        const symbol = symbolAt(bindings.name);
        if (symbol) namespaces.add(symbol);
      } else if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (element.isTypeOnly) continue;
          const imported = (element.propertyName ?? element.name).text;
          if (!SPAWN_FUNCTIONS.has(imported)) continue;
          const symbol = symbolAt(element.name);
          if (symbol) direct.set(symbol, imported);
        }
      }
    }
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer &&
      isChildProcessLoad(node.initializer)
    ) {
      if (ts.isIdentifier(node.name)) {
        const symbol = symbolAt(node.name);
        if (symbol) namespaces.add(symbol);
      } else if (ts.isObjectBindingPattern(node.name)) {
        bindDestructuring(node.name);
      }
    }
    ts.forEachChild(node, collectBindings);
  };
  collectBindings(source);

  /** The spawn function an expression names, or undefined. */
  const spawnFunctionOf = (expression) => {
    const node = unwrap(expression);
    // `promisify(execFile)`, called inline as `promisify(execFile)(…)`.
    if (ts.isCallExpression(node) && isPromisify(node.expression) && node.arguments[0]) {
      return spawnFunctionOf(node.arguments[0]);
    }
    if (ts.isIdentifier(node)) {
      const symbol = symbolAt(node);
      return symbol ? direct.get(symbol) : undefined;
    }
    if (ts.isPropertyAccessExpression(node) && SPAWN_FUNCTIONS.has(node.name.text)) {
      const target = unwrap(node.expression);
      if (ts.isIdentifier(target)) {
        const symbol = symbolAt(target);
        if (symbol && namespaces.has(symbol)) return node.name.text;
      }
      if (isChildProcessLoad(target)) return node.name.text;
    }
    return undefined;
  };

  // Promisified aliases, `const run = promisify(execFile)`, to a fixed point.
  for (let grew = true; grew;) {
    grew = false;
    const collectAliases = (node) => {
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
        const init = unwrap(node.initializer);
        if (ts.isCallExpression(init) && isPromisify(init.expression) && init.arguments[0]) {
          const named = spawnFunctionOf(init.arguments[0]);
          const symbol = symbolAt(node.name);
          if (named && symbol && !direct.has(symbol)) {
            direct.set(symbol, named);
            grew = true;
          }
        }
      }
      ts.forEachChild(node, collectAliases);
    };
    collectAliases(source);
  }

  /** Symbols given `x.windowsHide = true` somewhere in the file. */
  const assignedHide = new Set();
  const collectAssignments = (node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === 'windowsHide' &&
      ts.isIdentifier(node.left.expression) &&
      isLiteralTrue(node.right)
    ) {
      const symbol = symbolAt(node.left.expression);
      if (symbol) assignedHide.add(symbol);
    }
    ts.forEachChild(node, collectAssignments);
  };
  collectAssignments(source);

  const functionReturns = (declaration) => {
    const body = declaration.body;
    if (!body) return [];
    if (!ts.isBlock(body)) return [body];
    const results = [];
    const visit = (node) => {
      if (ts.isFunctionLike(node)) return;
      if (ts.isReturnStatement(node) && node.expression) results.push(node.expression);
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(body, visit);
    return results;
  };

  /** Whether an expression visibly yields an object that sets windowsHide. */
  const provides = (expression, seen = new Set()) => {
    const node = unwrap(expression);
    if (seen.has(node)) return false;
    seen.add(node);
    if (ts.isObjectLiteralExpression(node)) {
      return node.properties.some((property) => {
        if (ts.isSpreadAssignment(property)) return provides(property.expression, seen);
        const name = property.name;
        // Only the literal `true` counts: `false`, `platform !== 'win32'` or
        // a variable could leave the window visible on Windows, so such a
        // site needs a reasoned marker instead.
        return (
          ts.isPropertyAssignment(property) &&
          (ts.isIdentifier(name) || ts.isStringLiteral(name)) &&
          name.text === 'windowsHide' &&
          isLiteralTrue(property.initializer)
        );
      });
    }
    if (ts.isConditionalExpression(node)) {
      if (provides(node.whenTrue, new Set(seen)) && provides(node.whenFalse, new Set(seen))) {
        return true;
      }
      // `...(platform === 'win32' ? { windowsHide: true } : {})`: the empty
      // branch is the POSIX one, where the flag means nothing.
      const empty = (branch) => {
        const inner = unwrap(branch);
        return ts.isObjectLiteralExpression(inner) && inner.properties.length === 0;
      };
      return (
        mentionsWindows(node.condition) &&
        ((empty(node.whenFalse) && provides(node.whenTrue, seen)) ||
          (empty(node.whenTrue) && provides(node.whenFalse, seen)))
      );
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken
    ) {
      // `...(platform === 'win32' && { windowsHide: true })`
      return mentionsWindows(node.left) && provides(node.right, seen);
    }
    if (ts.isIdentifier(node)) {
      const symbol = symbolAt(node);
      if (!symbol) return false;
      if (assignedHide.has(symbol)) return true;
      return (symbol.declarations ?? []).some(
        (declaration) =>
          ts.isVariableDeclaration(declaration) &&
          declaration.initializer !== undefined &&
          provides(declaration.initializer, seen),
      );
    }
    if (ts.isCallExpression(node)) {
      const callee = unwrap(node.expression);
      if (!ts.isIdentifier(callee)) return false;
      for (const declaration of symbolAt(callee)?.declarations ?? []) {
        let fn;
        if (ts.isFunctionDeclaration(declaration)) fn = declaration;
        else if (
          ts.isVariableDeclaration(declaration) &&
          declaration.initializer &&
          isFunction(unwrap(declaration.initializer))
        ) {
          fn = unwrap(declaration.initializer);
        }
        if (!fn) continue;
        const returns = functionReturns(fn);
        if (returns.length > 0 && returns.every((value) => provides(value, seen))) return true;
      }
      return false;
    }
    return false;
  };

  // Comment blocks, with consecutive `//` lines merged into one block.
  const lineOf = (position) => source.getLineAndCharacterOfPosition(position).line;
  /**
   * Lines are 0-based; `pos` is the offset where the block's first comment
   * starts.
   * @type {{ start: number, end: number, pos: number, text: string, single: boolean }[]}
   */
  const blocks = [];
  // Comments come from the parsed tree (leading and trailing trivia of every
  // node), so template literals and regular expressions cannot hide or fake one.
  const ranges = new Map();
  const collectComments = (node) => {
    for (const range of [
      ...(ts.getLeadingCommentRanges(text, node.pos) ?? []),
      // A same-line comment after a token (`x, // note`) trails that token.
      ...(ts.getTrailingCommentRanges(text, node.pos) ?? []),
      ...(ts.getTrailingCommentRanges(text, node.end) ?? []),
    ]) {
      ranges.set(range.pos, range);
    }
    ts.forEachChild(node, collectComments);
  };
  collectComments(source);
  collectComments(source.endOfFileToken);
  for (const range of [...ranges.values()].sort((a, b) => a.pos - b.pos)) {
    const single = range.kind === ts.SyntaxKind.SingleLineCommentTrivia;
    const start = lineOf(range.pos);
    const end = lineOf(range.end);
    const comment = text.slice(range.pos, range.end);
    const last = blocks.at(-1);
    if (single && last && last.single && last.end === start - 1) {
      last.end = end;
      last.text += `\n${comment}`;
    } else {
      blocks.push({ start, end, pos: range.pos, text: comment, single });
    }
  }
  const markerReason = (block) => {
    const at = block.text.indexOf(MARKER);
    if (at < 0) return undefined;
    return block.text
      .slice(at + MARKER.length)
      .split('\n')[0]
      .replace(/\*\/\s*$/, '')
      .trim();
  };

  /** The statement that encloses a node. */
  const statementOf = (node) => {
    let current = node;
    while (
      current.parent &&
      !ts.isSourceFile(current.parent) &&
      !ts.isBlock(current.parent) &&
      !ts.isModuleBlock(current.parent) &&
      !ts.isCaseClause(current.parent) &&
      !ts.isDefaultClause(current.parent)
    ) {
      current = current.parent;
    }
    return current;
  };

  /** @type {{ line: number, column: number, message: string }[]} */
  const problems = [];
  const report = (node, message) => {
    const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
    problems.push({ line: line + 1, column: character + 1, message });
  };

  const inTypePosition = (node) => {
    for (let current = node.parent; current; current = current.parent) {
      if (ts.isTypeNode(current)) return true;
      if (ts.isStatement(current) || ts.isExpression(current)) return false;
    }
    return false;
  };

  /** Whether a reference to a spawn function is used as a value. */
  const escapes = (node) => {
    const parent = node.parent;
    if (!parent) return false;
    if (ts.isCallExpression(parent) && unwrap(parent.expression) === node) return false;
    if (
      (ts.isParenthesizedExpression(parent) ||
        ts.isAsExpression(parent) ||
        ts.isNonNullExpression(parent)) &&
      parent.parent &&
      ts.isCallExpression(parent.parent) &&
      unwrap(parent.parent.expression) === node
    ) {
      return false;
    }
    if (ts.isCallExpression(parent) && isPromisify(parent.expression)) return false;
    if (isFallback(parent)) {
      // An operand of `(injected ?? spawn)(…)`: checked at that call.
      let outer = parent;
      while (outer.parent && ts.isParenthesizedExpression(outer.parent)) outer = outer.parent;
      if (
        outer.parent &&
        ts.isCallExpression(outer.parent) &&
        unwrap(outer.parent.expression) === parent
      ) {
        return false;
      }
    }
    if (
      (ts.isImportSpecifier(parent) ||
        ts.isBindingElement(parent) ||
        ts.isVariableDeclaration(parent) ||
        ts.isImportClause(parent) ||
        ts.isNamespaceImport(parent)) &&
      (parent.name === node || parent.propertyName === node)
    ) {
      return false;
    }
    if (ts.isPropertyAccessExpression(parent) && parent.expression === node) return false;
    return !inTypePosition(node);
  };

  /** The spawn function a callee calls, including `(injected ?? spawn)(…)`. */
  const calledFunction = (callee) => {
    const node = unwrap(callee);
    if (isFallback(node)) return spawnFunctionOf(node.left) ?? spawnFunctionOf(node.right);
    return spawnFunctionOf(node);
  };

  /** Every spawn call, and every spawn function used as a value, in order. */
  const sites = [];
  const collectSites = (node) => {
    if (ts.isCallExpression(node)) {
      const name = calledFunction(node.expression);
      if (name) sites.push({ node, name, value: false });
    } else if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
      const name = spawnFunctionOf(node);
      if (name && escapes(node)) sites.push({ node, name, value: true });
    }
    ts.forEachChild(node, collectSites);
  };
  collectSites(source);
  for (const site of sites) {
    site.start = site.node.getStart(source);
    site.end = site.node.getEnd();
    site.statement = statementOf(site.node);
  }

  /**
   * The one site a marker block exempts. A block may sit on the line before
   * a site's statement, or inside that statement (up to a trailing comment
   * on its last line). Among the sites it could name it exempts, in order:
   * the innermost site whose text contains it (a comment between wrapped
   * arguments), else the site it trails on the same line, else the first
   * site after it. One marker never covers a second call in a statement.
   */
  const targetOf = (block) => {
    const eligible = sites.filter(({ statement }) => {
      const first = lineOf(statement.getStart(source));
      const above = block.end === first - 1;
      const within =
        block.pos >= statement.getStart(source) && block.start <= lineOf(statement.getEnd());
      return above || within;
    });
    const containing = eligible
      .filter((site) => site.start <= block.pos && block.pos < site.end)
      .sort((a, b) => a.end - a.start - (b.end - b.start));
    if (containing.length > 0) return containing[0];
    const trailed = eligible
      .filter((site) => site.end <= block.pos && lineOf(site.end) === block.start)
      .sort((a, b) => b.end - a.end);
    if (trailed.length > 0) return trailed[0];
    const following = eligible
      .filter((site) => site.start >= block.pos)
      .sort((a, b) => a.start - b.start);
    return following[0];
  };

  /** Site -> the reason its marker gives. */
  const exempted = new Map();
  for (const block of blocks) {
    const reason = markerReason(block);
    if (reason === undefined) continue;
    const target = targetOf(block);
    if (target && !exempted.has(target)) exempted.set(target, reason);
  }

  for (const site of sites) {
    const { node, name } = site;
    const reason = exempted.get(site);
    if (reason !== undefined) {
      if (reason.length === 0) report(node, `"${MARKER}" needs a reason after it`);
      continue;
    }
    if (site.value) {
      report(
        node,
        `${name} is passed on as a value, so its call cannot be checked: mark it "${MARKER} <reason>"`,
      );
      continue;
    }
    const options = node.arguments.slice(1).filter((argument) => !isFunction(argument));
    if (options.length === 0) {
      report(
        node,
        `${name}() has no options: pass { windowsHide: true } or mark it "${MARKER} <reason>"`,
      );
    } else if (!options.some((argument) => provides(argument))) {
      report(
        node,
        `${name}() options do not visibly set windowsHide: true: set it or mark the call "${MARKER} <reason>"`,
      );
    }
  }
  problems.sort((a, b) => a.line - b.line || a.column - b.column);
  return problems;
}
