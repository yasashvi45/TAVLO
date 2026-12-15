import {escapeHtml} from '../utils/dom.js';

export const MEDIA_ASSETS_SPECS = Object.freeze({
  editorialHero: {
    defaultSrc: '/src/assets/images/hero_editorial_indian_table_1797036650347.jpg',
    width: 1360,
    height: 765,
  },
  eveningBakerySurplus: {
    defaultSrc: '/src/assets/images/story_evening_bakery_surplus_1797036651129.jpg',
    width: 960,
    height: 720,
  },
  pickupCounterHandoff: {
    defaultSrc: '/src/assets/images/story_surplus_pickup_handoff_1797036650850.jpg',
    width: 960,
    height: 720,
  },
  heroSpread: {
    defaultSrc: '/assets/images/hero_andhra_feast-1360.jpg',
    avifSrcSet:
      '/assets/images/hero_andhra_feast-720.avif 720w, /assets/images/hero_andhra_feast-1360.avif 1360w',
    webpSrcSet:
      '/assets/images/hero_andhra_feast-720.webp 720w, /assets/images/hero_andhra_feast-1360.webp 1360w',
    jpgSrcSet:
      '/assets/images/hero_andhra_feast-720.jpg 720w, /assets/images/hero_andhra_feast-1360.jpg 1360w',
    width: 1360,
    height: 765,
  },
  partnerCounter: {
    defaultSrc: '/assets/images/partner_indian_takeaway-960.jpg',
    avifSrcSet:
      '/assets/images/partner_indian_takeaway-480.avif 480w, /assets/images/partner_indian_takeaway-960.avif 960w',
    webpSrcSet:
      '/assets/images/partner_indian_takeaway-480.webp 480w, /assets/images/partner_indian_takeaway-960.webp 960w',
    jpgSrcSet:
      '/assets/images/partner_indian_takeaway-480.jpg 480w, /assets/images/partner_indian_takeaway-960.jpg 960w',
    width: 960,
    height: 720,
  },
  andhraMeals: {
    defaultSrc: '/assets/images/cat_andhra_meals-960.jpg',
    avifSrcSet:
      '/assets/images/cat_andhra_meals-480.avif 480w, /assets/images/cat_andhra_meals-960.avif 960w',
    webpSrcSet:
      '/assets/images/cat_andhra_meals-480.webp 480w, /assets/images/cat_andhra_meals-960.webp 960w',
    jpgSrcSet:
      '/assets/images/cat_andhra_meals-480.jpg 480w, /assets/images/cat_andhra_meals-960.jpg 960w',
    width: 960,
    height: 720,
  },
  indianBakery: {
    defaultSrc: '/assets/images/cat_indian_bakery-960.jpg',
    avifSrcSet:
      '/assets/images/cat_indian_bakery-480.avif 480w, /assets/images/cat_indian_bakery-960.avif 960w',
    webpSrcSet:
      '/assets/images/cat_indian_bakery-480.webp 480w, /assets/images/cat_indian_bakery-960.webp 960w',
    jpgSrcSet:
      '/assets/images/cat_indian_bakery-480.jpg 480w, /assets/images/cat_indian_bakery-960.jpg 960w',
    width: 960,
    height: 720,
  },
  indianProduce: {
    defaultSrc: '/assets/images/cat_indian_produce-960.jpg',
    avifSrcSet:
      '/assets/images/cat_indian_produce-480.avif 480w, /assets/images/cat_indian_produce-960.avif 960w',
    webpSrcSet:
      '/assets/images/cat_indian_produce-480.webp 480w, /assets/images/cat_indian_produce-960.webp 960w',
    jpgSrcSet:
      '/assets/images/cat_indian_produce-480.jpg 480w, /assets/images/cat_indian_produce-960.jpg 960w',
    width: 960,
    height: 720,
  },
  andhraSnacksSweets: {
    defaultSrc: '/assets/images/cat_andhra_snacks_sweets-960.jpg',
    avifSrcSet:
      '/assets/images/cat_andhra_snacks_sweets-480.avif 480w, /assets/images/cat_andhra_snacks_sweets-960.avif 960w',
    webpSrcSet:
      '/assets/images/cat_andhra_snacks_sweets-480.webp 480w, /assets/images/cat_andhra_snacks_sweets-960.webp 960w',
    jpgSrcSet:
      '/assets/images/cat_andhra_snacks_sweets-480.jpg 480w, /assets/images/cat_andhra_snacks_sweets-960.jpg 960w',
    width: 960,
    height: 720,
  },
});

export function renderResponsivePicture(
  spec,
  {
    alt = 'TAVLO Indian surplus food',
    className = '',
    sizes = '(min-width: 960px) 46vw, 100vw',
    priority = false,
    fallbackTitle = 'TAVLO Surplus Food',
  } = {},
) {
  if (!spec?.defaultSrc) return '';
  const avifSource = spec.avifSrcSet
    ? `<source type="image/avif" srcset="${escapeHtml(spec.avifSrcSet)}" sizes="${escapeHtml(sizes)}" />`
    : '';
  const webpSource = spec.webpSrcSet
    ? `<source type="image/webp" srcset="${escapeHtml(spec.webpSrcSet)}" sizes="${escapeHtml(sizes)}" />`
    : '';
  const jpgSrcSetAttr = spec.jpgSrcSet
    ? `srcset="${escapeHtml(spec.jpgSrcSet)}" sizes="${escapeHtml(sizes)}"`
    : '';

  return `
    <picture>
      ${avifSource}
      ${webpSource}
      <img
        src="${escapeHtml(spec.defaultSrc)}"
        ${jpgSrcSetAttr}
        width="${escapeHtml(spec.width)}"
        height="${escapeHtml(spec.height)}"
        alt="${escapeHtml(alt)}"
        ${className ? `class="${escapeHtml(className)}"` : ''}
        loading="${priority ? 'eager' : 'lazy'}"
        fetchpriority="${priority ? 'high' : 'auto'}"
        decoding="async"
        referrerpolicy="no-referrer"
        data-fallback-title="${escapeHtml(fallbackTitle)}"
      />
    </picture>
  `;
}

export const CURATED_AISLE_SHOWCASE = Object.freeze([
  {
    id: 'meals',
    title: 'Meals & Biryani',
    category: 'Meals & Ready to Eat',
    subtitle: 'Andhra meals, biryani, pulao & tiffins',
    media: MEDIA_ASSETS_SPECS.andhraMeals,
    alt: 'South Indian chicken and veg biryani, vegetable pulao, spicy Andhra curry, pappu, curd, and crisp masala dosa with chutneys',
  },
  {
    id: 'bakery',
    title: 'Indian Bakery',
    category: 'Bakery & Desserts',
    subtitle: 'Aloo puffs, milk bread, pastries & biscuits',
    media: MEDIA_ASSETS_SPECS.indianBakery,
    alt: 'Flaky Indian bakery aloo puffs, khari, sliced milk bread, pistachio cream pastry, jeera cookies, and Osmania biscuits',
  },
  {
    id: 'produce-groceries',
    title: 'Produce & Groceries',
    category: 'Vegetables',
    subtitle: 'Fresh market produce, rice, pulses & spices',
    media: MEDIA_ASSETS_SPECS.indianProduce,
    alt: 'Fresh Indian market basket of drumsticks, bhindi, brinjal, mangoes, and bananas beside basmati rice, toor dal, flour, and spices',
  },
  {
    id: 'snacks-sweets',
    title: 'Snacks & Sweets',
    category: 'Snacks & Savouries',
    subtitle: 'Samosa, mirchi bajji, punugulu, laddu & pootharekulu',
    media: MEDIA_ASSETS_SPECS.andhraSnacksSweets,
    alt: 'Golden samosas, mirchi bajji, punugulu, murukku, saffron boondi laddu, kaju katli, gulab jamun, and Atreyapuram pootharekulu',
  },
  {
    id: 'dairy',
    title: 'Dairy & Essentials',
    category: 'Dairy & Eggs',
    subtitle: 'Fresh milk, curd, paneer, cheese & farm eggs',
    media: null,
    svgKind: 'dairy',
    alt: 'Fresh dairy can, earthen curd pot, paneer cubes, and farm eggs illustration',
  },
]);

function renderDairyVectorTile() {
  return `
    <div class="aisle-vector-graphic" role="img" aria-label="Fresh milk, curd, paneer, cheese, and farm eggs">
      <svg width="112" height="84" viewBox="0 0 112 84" fill="none" aria-hidden="true">
        <rect x="16" y="22" width="24" height="44" rx="5" fill="#FBF8F1" stroke="#173F35" stroke-width="2.2"/>
        <path d="M21 22V15h14v7" stroke="#173F35" stroke-width="2.2" stroke-linecap="round"/>
        <rect x="20" y="34" width="16" height="12" rx="2" fill="#D6E1D6"/>
        <path d="M46 54c0 9 7.5 14 17 14s17-5 17-14H46Z" fill="#E6AC45" stroke="#173F35" stroke-width="2.2" stroke-linejoin="round"/>
        <ellipse cx="63" cy="54" rx="17" ry="4.5" fill="#FBF8F1" stroke="#173F35" stroke-width="2.2"/>
        <rect x="74" y="28" width="18" height="14" rx="2.5" fill="#FBF8F1" stroke="#173F35" stroke-width="2.2"/>
        <rect x="81" y="33" width="17" height="14" rx="2.5" fill="#FFFFFF" stroke="#173F35" stroke-width="2.2"/>
        <ellipse cx="92" cy="60" rx="6.5" ry="8.5" fill="#FBF8F1" stroke="#173F35" stroke-width="2"/>
      </svg>
    </div>
  `;
}

export function renderCuratedAisleCard(aisle) {
  return `
    <button type="button" class="aisle-card" data-aisle-cat="${escapeHtml(aisle.category)}">
      <div class="aisle-card-media">
        ${
          aisle.media
            ? renderResponsivePicture(aisle.media, {
                alt: aisle.alt,
                sizes: '(min-width: 1120px) 220px, (min-width: 640px) 44vw, 90vw',
                priority: false,
                fallbackTitle: aisle.title,
              })
            : renderDairyVectorTile()
        }
      </div>
      <div class="aisle-card-body">
        <span class="aisle-card-title">${escapeHtml(aisle.title)}</span>
        <span class="aisle-card-sub">${escapeHtml(aisle.subtitle)}</span>
      </div>
    </button>
  `;
}
