import { initHistoryDropdown, recordPaste } from './history.js';

// Record this paste visit (path is e.g. /abc123.md or /abc123)
const match = window.location.pathname.match(/^\/([^/]+)$/);
if (match) recordPaste(match[1]);

initHistoryDropdown(document.getElementById('history-select'));
