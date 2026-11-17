import type { ReactNode } from "react";

// 021: how an email body looks once sent. **bold** → <strong>, links clickable. Mirrors server/src/lib/email-format.ts.
const PARTS = /(\*\*(?=\S)[^*\n]*?\S\*\*|https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g;

export function EmailPreview({ body }: { body: string }): ReactNode {
  return (
    <div className="post-text email-body">
      {body.split(PARTS).map((p, i) =>
        p.startsWith("**") && p.endsWith("**") && p.length > 4 ? (
          <strong key={i}>{p.slice(2, -2)}</strong>
        ) : /^https?:\/\//.test(p) ? (
          <a key={i} href={p} target="_blank" rel="noreferrer">
            {p}
          </a>
        ) : (
          p
        ),
      )}
    </div>
  );
}

/** HR phone numbers as tap-to-call links (021). */
export function PhoneLinks({ phones }: { phones: string[] }): ReactNode {
  if (!phones.length) return null;
  return (
    <>
      {phones.map((p) => (
        <a key={p} className="badge phone mono" href={`tel:${p.replace(/\s/g, "")}`} title="Call HR">
          📞 {p}
        </a>
      ))}
    </>
  );
}
