import picomatch from 'picomatch';
import { FileSearchError } from '../../harness/ports/file-search.ts';

export function searchMatcher(pattern: string) {
  try {
    const normalized = pattern.replaceAll('\\', '/').replace(/^\.\//, '');
    return picomatch(normalized, {
      dot: true,
      basename: !normalized.includes('/'),
      strictBrackets: true,
      nonegate: true,
      noextglob: true,
      maxLength: 2_048,
    });
  } catch {
    throw new FileSearchError('search-invalid-pattern');
  }
}
