// Display name for a blog post author.
export function authorName(post) {
  const a = post?.author;
  if (!a || (!a.first && !a.last)) return 'Anonymous';
  return [a.first, a.last].filter(Boolean).join(' ');
}
