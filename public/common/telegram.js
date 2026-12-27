const proxy = window.TelegramWebviewProxy;
const LAUNCH = 'stashboard.telegram';

export const inTelegram = Boolean(proxy);

const tell = (event, data) => proxy.postEvent(event, JSON.stringify(data ?? {}));

export function settleInTelegram() {
  if (!inTelegram) return;
  const color = document.querySelector('meta[name="theme-color"]').content;
  tell('web_app_set_header_color', { color });
  tell('web_app_set_background_color', { color });
  tell('web_app_set_bottom_bar_color', { color });
  tell('web_app_setup_swipe_behavior', { allow_vertical_swipe: false });
  tell('web_app_expand');
  tell('web_app_ready');
  document.addEventListener('click', (event) => {
    const link = event.target.closest?.('a[target="_blank"]');
    if (!link || event.defaultPrevented) return;
    event.preventDefault();
    tell('web_app_open_link', { url: link.href });
  });
}

export const keepLaunch = (data) => sessionStorage.setItem(LAUNCH, data);
export const keptLaunch = () => sessionStorage.getItem(LAUNCH) ?? undefined;
export const dropLaunch = () => sessionStorage.removeItem(LAUNCH);
