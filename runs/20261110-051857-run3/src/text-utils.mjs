export function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function truncate(text, limit) {
  if (limit <= 0) return '';
  return text.slice(0, limit);
}