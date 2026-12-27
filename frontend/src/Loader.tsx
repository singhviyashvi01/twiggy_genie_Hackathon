import './loader.css';

/** Adapted from the supplied pizza loader reference; kept dependency-free for Twiggy's Vite app. */
export default function Loader() {
  return (
    <div className="twiggy-loader" role="status" aria-label="Loading Twiggy Genie">
      <svg className="twiggy-loader-pizza" width="168" height="158" viewBox="0 0 168 158" fill="none" aria-hidden="true">
        <g className="twiggy-loader-pizza-art">
          <circle cx="82" cy="79.5" r="55" fill="#FDDBA9" stroke="#EE9758" strokeWidth="2" />
          <path d="M82 79.5 110 34.9A55 55 0 0 1 138 79.5H82Z" fill="#FDDBA9" stroke="#EE9758" strokeWidth="2" />
          <path d="m82 79.5 28 44.6a55 55 0 0 1-56 0L82 79.5Z" fill="#FDDBA9" stroke="#EE9758" strokeWidth="2" />
          <path d="M82 79.5 54 34.9a55 55 0 0 0-28 44.6h56Z" fill="#FDDBA9" stroke="#EE9758" strokeWidth="2" />
          <path d="m82 79.5-28 44.6A55 55 0 0 0 82 131V79.5Z" fill="#FDDBA9" stroke="#EE9758" strokeWidth="2" />
          <circle cx="114" cy="63" r="6" fill="#F12424" />
          <circle cx="82" cy="56" r="6" fill="#F12424" />
          <circle cx="119" cy="99" r="6" fill="#F12424" />
          <circle cx="78" cy="103" r="6" fill="#F12424" />
          <circle cx="64" cy="70" r="6" fill="#F12424" />
          <circle cx="42" cy="99" r="6" fill="#F12424" />
          <path d="M121 47c4-3 7-2 9 1-3 3-6 4-10 3l1-4Zm-31 4c4-3 7-2 9 1-3 3-6 4-10 3l1-4Zm-34 9c4-3 7-2 9 1-3 3-6 4-10 3l1-4Z" fill="#1EAA07" stroke="#FDDBA9" />
          <path d="m130 65-4 4m-55-31-4 4m44 69-4 4m-46-24-4 4" stroke="#111" strokeWidth="2" strokeLinecap="round" />
        </g>
      </svg>
      <span className="twiggy-loader-label">Twiggy is getting things ready…</span>
    </div>
  );
}
