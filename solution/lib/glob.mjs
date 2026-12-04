// Glob matching for paths, the same shape as Claude Code's `paths:` patterns: **, *, ?, {a,b}.

function expandBraces(pattern) {
  const m = pattern.match(/\{([^{}]*)\}/);
  if (!m) return [pattern];
  return m[1].split(',').flatMap((part) => expandBraces(pattern.slice(0, m.index) + part + pattern.slice(m.index + m[0].length)));
}

function toRegex(pattern) {
  let re = '';
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === '*' && pattern[i + 1] === '*') {
      const slash = pattern[i + 2] === '/';
      re += slash ? '(?:.*/)?' : '.*';
      i += slash ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else if (c === '?') re += '[^/]';
    else re += c.replace(/[.+^$()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

export function matches(path, pattern) {
  const p = path.replace(/^\.\//, '');
  return expandBraces(pattern.replace(/^\.\//, '')).some((one) => {
    const clean = one.replace(/\/$/, '');
    // A bare folder means everything under it.
    if (!/[*?]/.test(clean) && (p === clean || p.startsWith(`${clean}/`))) return true;
    return toRegex(clean).test(p);
  });
}

export const matchesAny = (path, patterns = []) => patterns.some((pattern) => matches(path, pattern));
