import { useState } from 'react';
import { codeWords, decodeCode, type Keys } from '../../sdk/crypto.ts';
import { seal, sealedText } from '../../sdk/seal.ts';

/** The sender chose this name, so only its last part counts. */
export function saveFile(name: string, data: Uint8Array) {
  const safe = name.replace(/^.*[\\/]/, '').replace(/[^\w.\- ]/g, '_').replace(/^\.+/, '') || 'opened';
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([data as BlobPart], { type: 'application/octet-stream' }));
  a.download = safe;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
}

/** Used by the app, which can sign, and by the open Tools page, which has no keys. */
export function SealForm({ sign }: { sign?: Pick<Keys, 'sign'> }) {
  const [code, setCode] = useState('');
  const [text, setText] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [signed, setSigned] = useState(true);
  const [out, setOut] = useState('');
  const [say, setSay] = useState<{ kind: 'good' | 'bad'; text: string } | null>(null);
  const [copied, setCopied] = useState('');
  let words = '';
  try { words = code.trim() ? codeWords(decodeCode(code)) : ''; } catch { /* still typing */ }
  const go = async () => {
    setOut(''); setSay(null); setCopied('');
    try {
      const to = decodeCode(code);
      const by = sign && signed ? sign : undefined;
      if (file) {
        saveFile(`${file.name}.oakseal`, seal(to, new Uint8Array(await file.arrayBuffer()), { name: file.name, sign: by }));
        setSay({ kind: 'good', text: 'Sealed and saved to your downloads. Send them that file.' });
      } else {
        setOut(sealedText(seal(to, new TextEncoder().encode(text), { sign: by })));
        setSay({ kind: 'good', text: 'Sealed. Copy it and send it any way you like.' });
      }
    } catch (e) { setSay({ kind: 'bad', text: (e as Error).message }); }
  };
  return (
    <form onSubmit={(e) => { e.preventDefault(); go(); }}>
      <label>Their payment code<textarea className="short" spellCheck={false} placeholder="oak1…" value={code} onChange={(e) => setCode(e.target.value)} />
        <small>{words ? <>Check words: <strong>{words}</strong></> : code.trim() ? 'This code is not complete yet.' : 'They find it in the app under Receive.'}</small></label>
      {!file && <label>Message<textarea className="plain" value={text} onChange={(e) => setText(e.target.value)} /></label>}
      <label>{file ? 'File' : 'Or a file, up to 25 MB'}<input type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
      {sign && <label className="check"><input type="checkbox" checked={signed} onChange={(e) => setSigned(e.target.checked)} /><span>Sign it with ML-DSA-65<br /><small>They see your signer words, and could show others that you wrote it.</small></span></label>}
      <div className="row"><button className="btn" disabled={!words || !(file || text)}>Seal it</button></div>
      <div aria-live="polite">{say && <div className={`say ${say.kind}`}>{say.text}</div>}</div>
      {out && <><textarea readOnly aria-label="Sealed message" value={out} /><div className="row"><button type="button" className="btn quiet small" onClick={() => navigator.clipboard.writeText(out).then(() => setCopied('Copied'), () => setCopied('Copy blocked'))}>{copied || 'Copy'}</button></div></>}
    </form>
  );
}
