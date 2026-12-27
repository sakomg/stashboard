import { post, submit } from '/common/auth.js';
import { dropLaunch, keepLaunch, settleInTelegram } from '/common/telegram.js';

const form = document.getElementById('opening');
const title = form.querySelector('h1');
const again = form.querySelector('button');
const launch = new URLSearchParams(location.hash.slice(1)).get('tgWebAppData');
const view = new URLSearchParams(location.search).get('view');

const open = () =>
  submit(form, async () => {
    title.textContent = 'Opening…';
    try {
      const { linked } = await post('/api/telegram/login', { launch });
      if (linked) dropLaunch();
      else keepLaunch(launch);
      location.replace(linked ? '/' : '/login');
    } catch (err) {
      title.textContent = 'Could not open';
      again.hidden = false;
      throw err;
    }
  });

form.addEventListener('submit', (event) => {
  event.preventDefault();
  open();
});

settleInTelegram();
if (view) sessionStorage.setItem('stashboard.view', view);
if (launch) open();
else location.replace('/');
