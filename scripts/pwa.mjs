import { chromium } from 'playwright';
import { buildPwa } from './vendor/gamekit/pwa-build.mjs';

const executablePath = process.env.PWA_CHROMIUM_EXECUTABLE;
const browser = executablePath ? { launch: () => chromium.launch({ executablePath }) } : chromium;

await buildPwa({
    chromium: browser,
    name: '곡갱이.io',
    shortName: '곡갱이.io',
    description: '돌에 금을 내고 밀어붙여, 한 번에 연쇄로 파쇄하세요.',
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
