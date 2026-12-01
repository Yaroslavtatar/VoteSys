/**
 * URL миниатюры для изображения. Миниатюры (`<имя>.thumb.webp`) создаются
 * при загрузке и скриптом `npm run optimize:media`. Для внешних ссылок
 * возвращается исходный URL. Если миниатюры нет, компонент откатывается на оригинал (onError).
 */
export function thumbUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  if (!url.startsWith('/media/') && !url.startsWith('/src/assets/')) return url;
  const clean = url.split('?')[0];
  const dot = clean.lastIndexOf('.');
  if (dot <= clean.lastIndexOf('/')) return url;
  return `${clean.slice(0, dot)}.thumb.webp`;
}
