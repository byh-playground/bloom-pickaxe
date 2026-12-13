import { chromium } from 'playwright';
import { buildPwa } from './vendor/gamekit/pwa-build.mjs';

const executablePath = process.env.PWA_CHROMIUM_EXECUTABLE;
const browser = executablePath ? { launch: () => chromium.launch({ executablePath }) } : chromium;

await buildPwa({
    chromium: browser,
    name: '곡갱이.io',
    shortName: '곡갱이.io',
    description:
        '돌 쪽으로 움직이면 자동 채굴, 대시로 밀어붙이면 연쇄 파쇄. 광물을 모아 곡괭이를 강화하고 대광맥 원정에 도전하세요.',
    lang: 'ko',
    icon: 'src/assets/app-icon.svg',
    maskableIcon: 'src/assets/app-icon.svg',
    share: 'src/assets/app-share.svg',
    themeColor: '#233f30',
    backgroundColor: '#233f30',
    startUrl: './',
    scope: './',
    crossOriginIsolation: false,
    siteUrl: 'https://byh-playground.github.io/bloom-pickaxe/',
    html: 'index.html',
    out: '.',
    check: process.argv.includes('--check'),
});
