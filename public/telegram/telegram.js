import { post } from '/common/auth.js';
import { onTryAgain, showNotOpened, showOpening } from '/common/loader.js';
import { dropLaunch, keepLaunch, settleInTelegram } from '/common/telegram.js';

const launch = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData');
const view = new URLSearchParams(location.search).get('view');

async function open() {
  showOpening();
  try {
    const { linked } = await post('/api/telegram/login', { launch });
    if (linked) dropLaunch();
    else keepLaunch(launch);
    location.replace(linked ? '/' : '/login');
  } catch (err) {
    showNotOpened(err.message);
  }
}

onTryAgain(open);
settleInTelegram();
if (view) sessionStorage.setItem('stashboard.view', view);
if (launch) open();
else location.replace('/');
