// Classic content script: content scripts can't be ES modules, so load the real entry point as one.
import(chrome.runtime.getURL('src/content/main.js')).catch((err) => console.error('karaoke: failed to load', err));
