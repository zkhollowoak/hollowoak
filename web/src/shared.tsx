import './styles.css';
import { useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

export const Logo = () => (
  <a className="logo" href="/">
    <svg viewBox="0 0 22 26" aria-hidden="true">
      <path fill="currentColor" fillRule="evenodd" d="M1 26C4 20 4 7 3 0h16c-1 7-1 20 2 26zM11 7c-3 0-4.500 4-4.500 7.500S8 20 11 20s4.500-2 4.500-5.500S14 7 11 7z" />
    </svg>
    Hollowoak
  </a>
);

const TOKEN = '0xee3a7a579a06af195322ecc769d6acdb27e684c8';

/** The project's token. The pool holds ETH and USDG only and never touches it. */
export function Token() {
  const [said, setSaid] = useState('');
  return (
    <p className="token">
      <strong>$HOLLOW</strong>
      <a href={`https://robinhoodchain.blockscout.com/token/${TOKEN}`} target="_blank" rel="noreferrer noopener">{TOKEN}</a>
      <button type="button" aria-label="Copy the $HOLLOW contract address" onClick={async () => {
        await navigator.clipboard.writeText(TOKEN).then(() => setSaid('Copied'), () => setSaid('Copy blocked'));
        setTimeout(() => setSaid(''), 1800);
      }}><span aria-live="polite">{said || 'Copy'}</span></button>
    </p>
  );
}

export const Footer = () => (
  <footer>
    <div className="wrap">
      <p>Hollowoak is an independent, unaudited project. It is not made, backed or reviewed by Robinhood. Only use what you can afford to lose.</p>
      <nav style={{ display: 'flex', gap: 24 }}><a href="/live.html">Live</a><a href="/tools.html">Tools</a><a href="/docs.html">Docs</a><a href="https://github.com/zkhollowoak/hollowoak">GitHub</a><a href="https://x.com/zkHollowOAK">X</a></nav>
      <Token />
    </div>
  </footer>
);

export const mount = (node: ReactNode) => createRoot(document.getElementById('root')!).render(node);
