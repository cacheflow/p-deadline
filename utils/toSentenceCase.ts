export function toCamelCase(str: string) {
  return str
    .trim()
    .split(/[^a-zA-Z]+/)
    .filter(Boolean)
    .map((word, index) => {
      const lowerCasedWord = word.toLowerCase();
      return index === 0
        ? lowerCasedWord
        : lowerCasedWord.charAt(0).toUpperCase() + lowerCasedWord.slice(1);
    })
    .join('');
}