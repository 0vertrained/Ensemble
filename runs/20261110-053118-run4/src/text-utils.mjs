export function slugify(text) {
  return text
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '');
}

export function truncate(text, limit) {
  if (text.length <= limit) {
    return text;
  }
  return text.slice(0, limit);
}