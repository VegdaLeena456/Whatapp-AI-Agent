const MAX_LENGTH = 200;

function tokenize(expression) {
  const tokens = [];
  let i = 0;

  while (i < expression.length) {
    const ch = expression[i];

    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }

    if (/[0-9.]/.test(ch)) {
      let j = i;
      while (j < expression.length && /[0-9.]/.test(expression[j])) j += 1;

      if (expression[j] === 'e' || expression[j] === 'E') {
        let k = j + 1;
        if (expression[k] === '+' || expression[k] === '-') k += 1;
        if (/[0-9]/.test(expression[k] ?? '')) {
          k += 1;
          while (k < expression.length && /[0-9]/.test(expression[k])) k += 1;
          j = k;
        }
      }

      const raw = expression.slice(i, j);
      const value = Number(raw);
      if (!Number.isFinite(value)) throw new Error(`Invalid number: ${raw}`);
      tokens.push({ type: 'number', value });
      i = j;
      continue;
    }

    if (/[a-zA-Z_]/.test(ch)) {
      let j = i;
      while (j < expression.length && /[a-zA-Z0-9_]/.test(expression[j])) j += 1;
      tokens.push({ type: 'ident', value: expression.slice(i, j) });
      i = j;
      continue;
    }

    if ('+-*/%^'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i += 1;
      continue;
    }

    if (ch === '(' || ch === ')') {
      tokens.push({ type: 'paren', value: ch });
      i += 1;
      continue;
    }

    if (ch === ',') {
      tokens.push({ type: 'comma', value: ch });
      i += 1;
      continue;
    }

    throw new Error(`Unsupported character: ${ch}`);
  }

  return tokens;
}

const FUNCTIONS = {
  sqrt: [Math.sqrt, 1],
  cbrt: [Math.cbrt, 1],
  abs: [Math.abs, 1],
  round: [Math.round, 1],
  floor: [Math.floor, 1],
  ceil: [Math.ceil, 1],
  sin: [Math.sin, 1],
  cos: [Math.cos, 1],
  tan: [Math.tan, 1],
  log: [Math.log10, 1],
  ln: [Math.log, 1],
  exp: [Math.exp, 1],
  pow: [Math.pow, 2],
};

/** Evaluates a math expression with a small, safe parser (no eval). */
export function evaluateExpression(input) {
  const expression = String(input ?? '').trim();
  if (!expression) throw new Error('Expression is empty');
  if (expression.length > MAX_LENGTH) throw new Error('Expression is too long');

  const tokens = tokenize(expression);
  let pos = 0;

  const peek = () => tokens[pos];
  const advance = () => tokens[pos++];

  function parseExpression() {
    let value = parseTerm();
    while (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = advance().value;
      const rhs = parseTerm();
      value = op === '+' ? value + rhs : value - rhs;
    }
    return value;
  }

  function parseTerm() {
    let value = parseFactor();
    while (peek()?.type === 'op' && ['*', '/', '%'].includes(peek().value)) {
      const op = advance().value;
      const rhs = parseFactor();
      if (op === '*') value *= rhs;
      else if (op === '/') {
        if (rhs === 0) throw new Error('Division by zero');
        value /= rhs;
      } else {
        value %= rhs;
      }
    }
    return value;
  }

  function parseFactor() {
    const value = parseUnary();
    if (peek()?.type === 'op' && peek().value === '^') {
      advance();
      const exponent = parseFactor();
      return value ** exponent;
    }
    return value;
  }

  function parseUnary() {
    if (peek()?.type === 'op' && (peek().value === '+' || peek().value === '-')) {
      const op = advance().value;
      const value = parseUnary();
      return op === '-' ? -value : value;
    }
    return parsePrimary();
  }

  function parsePrimary() {
    const token = advance();
    if (!token) throw new Error('Unexpected end of expression');

    if (token.type === 'number') return token.value;

    if (token.type === 'paren' && token.value === '(') {
      const value = parseExpression();
      const close = advance();
      if (!close || close.type !== 'paren' || close.value !== ')') {
        throw new Error('Missing closing parenthesis');
      }
      return value;
    }

    if (token.type === 'ident') {
      const name = token.value.toLowerCase();
      if (name === 'pi') return Math.PI;
      if (name === 'e') return Math.E;

      const open = advance();
      if (!open || open.type !== 'paren' || open.value !== '(') {
        throw new Error(`Expected "(" after ${name}`);
      }

      const args = [];
      if (!(peek()?.type === 'paren' && peek().value === ')')) {
        args.push(parseExpression());
        while (peek()?.type === 'comma') {
          advance();
          args.push(parseExpression());
        }
      }

      const close = advance();
      if (!close || close.type !== 'paren' || close.value !== ')') {
        throw new Error('Missing closing parenthesis');
      }

      const definition = FUNCTIONS[name];
      if (!definition) throw new Error(`Unknown function: ${name}`);
      const [fn, arity] = definition;
      if (args.length !== arity) throw new Error(`${name} expects ${arity} argument(s)`);
      return fn(...args);
    }

    throw new Error(`Unexpected token: ${token.value}`);
  }

  const result = parseExpression();
  if (pos !== tokens.length) throw new Error('Unexpected trailing input');
  if (!Number.isFinite(result)) throw new Error('Result is not a finite number');
  return Math.round(result * 1e12) / 1e12;
}

export const calculatorTool = {
  name: 'calculate',
  description:
    'Evaluate a mathematical expression. Use for arithmetic, percentages, powers, roots, and simple math functions instead of calculating mentally.',
  parameters: {
    type: 'OBJECT',
    properties: {
      expression: {
        type: 'STRING',
        description: 'Math expression, for example: (1200*0.18)+50, sqrt(144), or 2^10',
      },
    },
    required: ['expression'],
  },
  validate(args) {
    const expression = String(args?.expression ?? '').trim();
    if (!expression) return { ok: false, error: 'expression is required' };
    if (expression.length > MAX_LENGTH) return { ok: false, error: 'expression is too long' };
    return { ok: true, value: { expression } };
  },
  async execute({ expression }) {
    const result = evaluateExpression(expression);
    return { expression, result };
  },
};
