import { ImageOff, TriangleAlert } from 'lucide-react';
import { memo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import { safeHref, splitFrontmatter } from '../screens/skill-data';

/**
 * Raw HTML is never rendered (no rehype-raw: react-markdown drops it). Links keep only http, https and
 * mailto and open in a new tab without a referrer; images are not loaded (the CSP blocks remote ones anyway):
 * their alt text is shown instead.
 */
const components: Components = {
  a: ({ href, children }) => {
    const safe = safeHref(href);
    if (!safe) return <span className="md-dead-link">{children}</span>;
    return (
      <a href={safe} target="_blank" rel="noreferrer noopener">
        {children}
      </a>
    );
  },
  img: ({ alt }) => (
    <span className="md-image" title="Imagens não são carregadas no painel">
      <ImageOff size={12} aria-hidden />
      {alt ? alt : 'imagem'}
    </span>
  ),
};

/** Keeps every href as written; `components.a` decides what becomes a link. */
const keepUrl = (url: string) => url;

/** Frontmatter as a small key/value table, then the body rendered. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
  const { rows, body, error } = splitFrontmatter(text);
  return (
    <div className="min-w-0">
      {error && (
        <p className="mb-3 flex items-center gap-1.5 text-sm text-warn" role="note">
          <TriangleAlert size={13} aria-hidden />
          {error}
        </p>
      )}
      {rows && rows.length > 0 && (
        <table className="fm-table mb-5 w-full text-sm" aria-label="Frontmatter">
          <tbody>
            {rows.map(([k, v]) => (
              <tr key={k}>
                <th scope="row" className="w-32 py-1 pr-3 text-left align-top font-mono text-xs font-normal text-fg-3">
                  {k}
                </th>
                <td className="py-1 text-fg [overflow-wrap:anywhere]">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div className="md-body">
        <ReactMarkdown components={components} urlTransform={keepUrl} skipHtml={false}>
          {body}
        </ReactMarkdown>
      </div>
    </div>
  );
});
