export const SOURCES = {
  rsi: {
    label: 'StockCharts ChartSchool: RSI',
    href: 'https://chartschool.stockcharts.com/table-of-contents/technical-indicators-and-overlays/technical-indicators/relative-strength-index-rsi',
  },
  ma: {
    label: 'StockCharts ChartSchool: moving averages',
    href: 'https://chartschool.stockcharts.com/table-of-contents/technical-indicators-and-overlays/technical-overlays/moving-averages-simple-and-exponential',
  },
  funding: {
    label: 'Binance: funding rates',
    href: 'https://www.binance.com/en/support/faq/introduction-to-binance-futures-funding-rates-360033525031',
  },
  openInterest: { label: 'Wikipedia: open interest', href: 'https://en.wikipedia.org/wiki/Open_interest' },
  averageCost: { label: 'Wikipedia: average cost method', href: 'https://en.wikipedia.org/wiki/Average_cost_method' },
  fearGreed: {
    label: 'alternative.me: Fear & Greed Index',
    href: 'https://alternative.me/crypto/fear-and-greed-index/',
  },
  moneyWeighted: {
    label: 'Wikipedia: Modified Dietz method',
    href: 'https://en.wikipedia.org/wiki/Modified_Dietz_method',
  },
  binanceKeys: {
    label: 'Binance: how to create API keys',
    href: 'https://www.binance.com/en/support/faq/how-to-create-api-keys-on-binance-360002502072',
  },
  bybitKeys: {
    label: 'Bybit: how to create your API key',
    href: 'https://www.bybit.com/en/help-center/article/How-to-create-your-API-key',
  },
  okxKeys: {
    label: 'OKX: API key creation',
    href: 'https://www.okx.com/docs-v5/en/#overview-api-key-creation',
  },
  gateKeys: {
    label: 'Gate: how to create and manage API keys',
    href: 'https://www.gate.com/help/guide/faq/17521/how-to-utilize-api',
  },
  bingxKeys: {
    label: 'BingX: generate an API key',
    href: 'https://bingx-api.github.io/docs-v3/#/en/Quick%20Start/Signature%20Authentication',
  },
  dayTicker: {
    label: 'Binance: 24-hour price change',
    href: 'https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints#24hr-ticker-price-change-statistics',
  },
  dailyPrices: {
    label: 'Binance: daily candles',
    href: 'https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints#klinecandlestick-data',
  },
};

export const HELP = {
  rsi: {
    title: 'RSI',
    text: 'The Relative Strength Index compares the size of recent gains with recent losses over 14 periods, on a scale from 0 to 100. Above 70 is usually read as overbought, below 30 as oversold. Shown here on daily candles.',
    source: SOURCES.rsi,
  },
  rsiWeekly: {
    title: 'Weekly RSI',
    text: 'The same Relative Strength Index on weekly candles. It moves slower and shows the longer trend.',
    source: SOURCES.rsi,
  },
  funding: {
    title: 'Funding',
    text: 'Perpetual futures have no expiry, so longs and shorts pay each other a funding rate every few hours. A positive rate means longs pay shorts and leverage leans long. Shown as the three-day average per 8 hours. The usual resting rate on Binance is 0.01%.',
    source: SOURCES.funding,
  },
  ma200: {
    title: '200-day average',
    text: 'How far the price is above or below its average close over the last 200 days. A price far above it has run ahead of its long trend.',
    source: SOURCES.ma,
  },
  openInterest: {
    title: 'Open interest',
    text: 'The number of futures contracts still open. When it grows while the price rises, new leverage is coming in.',
    source: SOURCES.openInterest,
  },
  entry: {
    title: 'Average entry',
    text: 'The average price of what you hold now, each coin at its price when it arrived. Coins an account held when you added it count at the price of that day. Selling, or moving coins between your accounts, leaves it as it is.',
    source: SOURCES.averageCost,
  },
  basis: {
    title: 'Average cost',
    text: 'What you paid on average for the coins you hold now, from your trades and transfers on EVM, Solana, TON and Hedera wallets and Bybit. Select it to see every record, leave one out, set a price, or add a record by hand. Until every coin has a priced record, the share covered is shown next to it. A value marked ≈ is estimated from balance history instead.',
    source: SOURCES.averageCost,
  },
  marketChange: {
    title: 'Market',
    text: 'What prices, earnings, fees and futures results changed. Deposits, withdrawals and accounts added in the period are left out, here and in the changes at the top. The percentage is of the money that was there, counting each deposit or withdrawal from the day it was made.',
    source: SOURCES.moneyWeighted,
  },
  moved: {
    title: 'Deposits and withdrawals',
    text: 'Money that came from outside your accounts or left them. Trades and moves between your own accounts are not in it. ≈ marks an amount worked out from the change in balances, without a transfer record that confirms it. Transfers under 0.5% of the portfolio count only with a record, and Bybit transfers appear once its history is read, once a day.',
  },
  heldShare: {
    title: 'Share',
    text: 'The part of everything you hold, before loans are subtracted, so the zones and what is not scored add up to 100%. Positions shows shares of the net worth, which are larger when something is borrowed.',
  },
  heat: {
    title: 'Heat',
    text: "Stashboard's own score from 0 (cold) to 100 (overheated). It blends RSI, funding, the price against its 200-day average and open interest. It describes market conditions and is not advice.",
    source: { label: 'How heat is scored', href: '#signals' },
  },
  fearGreed: {
    title: 'Fear & Greed',
    text: "Rates the crypto market's mood from 0 (extreme fear) to 100 (extreme greed), from volatility, momentum and volume, social media, Bitcoin dominance and search trends. Updated once a day.",
    source: SOURCES.fearGreed,
  },
};

const FEAR_GREED_TONE = [
  [25, 'cold'],
  [45, 'cool'],
  [56, 'neutral'],
  [76, 'warm'],
  [101, 'hot'],
];
export const fearGreedTone = (value) => FEAR_GREED_TONE.find(([limit]) => value < limit)[1];
