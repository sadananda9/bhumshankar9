/*
 * BHUMSHANKAR PAHADI ORGANIK — catalogue (GENERATED FILE, do not edit)
 *
 * Edit public/assets/catalogue.json and run: node scripts/build-catalogue.mjs
 *
 * Prices are integer minor units (paisa), per ARCHITECTURE.md §9.2.
 * Images are first-party assets served from /assets/img.
 */

window.BPO_RULES = {
  "deliveryFee": 8000,
  "freeDeliveryOver": 150000,
  "minQty": 1,
  "maxQty": 99,
  "maxLines": 40,
  "currency": "NPR"
};

window.BPO_CATEGORIES = [
  {
    "id": "grains",
    "label": "Grains & Staples",
    "image": "rice.jpg",
    "blurb": "Rice, millet and stone-milled flours"
  },
  {
    "id": "oils",
    "label": "Oils & Ghee",
    "image": "ghee.jpg",
    "blurb": "Bilona ghee and cold-pressed oils"
  },
  {
    "id": "honey",
    "label": "Honey & Sweeteners",
    "image": "honey.jpg",
    "blurb": "Raw, single-origin hill honey"
  },
  {
    "id": "greens",
    "label": "Fresh Greens",
    "image": "greens.jpg",
    "blurb": "Cut to order in the Kathmandu hills"
  },
  {
    "id": "spices",
    "label": "Spices & Herbs",
    "image": "timur.jpg",
    "blurb": "Sun-dried timur and hill spices"
  }
];

window.BPO_PRODUCTS = [
  {
    "id": "honey",
    "name": "Kaski Wild Honey",
    "category": "honey",
    "unit": "500 g glass jar",
    "price": 125000,
    "image": "honey.jpg",
    "origin": "Syangja, Gandaki",
    "altitude": "1,400 m",
    "badge": "Raw & unheated",
    "short": "Raw, unheated honey from wild colonies in the mid-hill forests above the Kali Gandaki.",
    "description": "Harvested twice a year from wild colonies nesting in the forest edge above Syangja. Never heated, never blended, never fine-filtered — so it keeps its pollen, its slow crystallisation and the taste of the season it was gathered in. Expect notes of wild citrus and a warm, faintly smoky finish.",
    "notes": [
      "Single origin, single harvest",
      "Unheated and unfiltered",
      "Glass jar, reusable lid",
      "Crystallises naturally in winter"
    ],
    "featured": true
  },
  {
    "id": "ghee",
    "name": "A2 Bilona Cow Ghee",
    "category": "oils",
    "unit": "500 ml ceramic jar",
    "price": 189000,
    "image": "ghee.jpg",
    "origin": "Chitwan pastures",
    "altitude": "415 m",
    "badge": "Hand-churned",
    "short": "Curd-churned, slow-simmered ghee from indigenous A2 cows. Nutty, grainy, never blended.",
    "description": "Made the long way: whole milk is set to curd overnight, churned by hand, and the butter is simmered slowly over wood fire until the milk solids settle and turn gold. The result is grainy, aromatic and nutty — the ghee our grandmothers would recognise.",
    "notes": [
      "Indigenous A2 cow milk",
      "Curd-churned, not cream-separated",
      "Small batches, wood fire",
      "No colour or flavour added"
    ],
    "featured": true
  },
  {
    "id": "rice",
    "name": "Jumli Marshi Red Rice",
    "category": "grains",
    "unit": "1 kg cloth bag",
    "price": 38000,
    "image": "rice.jpg",
    "origin": "Jumla, Karnali",
    "altitude": "2,400 m",
    "badge": "Heritage variety",
    "short": "A 1,300-year-old high-altitude red rice. Earthy, chewy and rich in iron.",
    "description": "Grown at 2,400 metres in Jumla, this is one of the highest cultivated rice varieties in the world and one of the oldest still in use. It cooks firm and nutty, stains the pot a deep rose, and stands up to dal without turning to paste.",
    "notes": [
      "Heritage Jumli Marshi seed",
      "Rain-fed, high-altitude terraces",
      "Whole grain, unpolished",
      "Cloth bag, plastic-free"
    ],
    "featured": true
  },
  {
    "id": "millet",
    "name": "Kodo Millet",
    "category": "grains",
    "unit": "1 kg cloth bag",
    "price": 32000,
    "image": "millet.jpg",
    "origin": "Palpa, Lumbini",
    "altitude": "1,100 m",
    "badge": "Rain-fed",
    "short": "Hand-winnowed kodo millet for dhindo, porridge and everyday roti blends.",
    "description": "A hardy, rain-fed grain that needs almost nothing from the land. We buy it cleaned and hand-winnowed, never polished, so the bran and its slow-release energy stay intact. Toast it dry before cooking for a deeper, nuttier dhindo.",
    "notes": [
      "Rain-fed, low-input crop",
      "Hand-winnowed",
      "Whole grain, unpolished",
      "Naturally gluten-free"
    ],
    "featured": true
  },
  {
    "id": "greens",
    "name": "Himalayan Greens Basket",
    "category": "greens",
    "unit": "approx. 1.2 kg basket",
    "price": 45000,
    "image": "greens.jpg",
    "origin": "Kavre, Bagmati",
    "altitude": "1,500 m",
    "badge": "Cut this week",
    "short": "A seasonal basket of mustard greens, spinach, coriander and spring onion.",
    "description": "Cut to order on small Kavre holdings and packed the same morning. The mix changes with the season — in winter you will see more mustard and methi, in summer more spinach and coriander. Nothing is stored in cold chain for days; it is picked, packed and sent.",
    "notes": [
      "Cut to order, same-day packing",
      "Seasonal mix, five to seven bunches",
      "No synthetic ripening",
      "Woven basket, returnable"
    ],
    "featured": true
  },
  {
    "id": "oil",
    "name": "Cold-Pressed Mustard Oil",
    "category": "oils",
    "unit": "1 L dark bottle",
    "price": 62000,
    "image": "oil.jpg",
    "origin": "Bardiya, Lumbini",
    "altitude": "150 m",
    "badge": "Single-pressed",
    "short": "Single-pressed at low temperature. Sharp, clear and properly pungent.",
    "description": "Pressed once, slowly, without heat or solvent. The oil stays cloudy for a few days and then clears to a deep gold. It is sharp enough for achaar and heady enough for tempering dal — the way mustard oil is supposed to taste.",
    "notes": [
      "Single cold press",
      "No refining, no solvent",
      "Dark glass to protect from light",
      "Best within 12 months"
    ],
    "featured": true
  },
  {
    "id": "timur",
    "name": "Timur (Sichuan Pepper)",
    "category": "spices",
    "unit": "100 g paper pouch",
    "price": 41000,
    "image": "timur.jpg",
    "origin": "Baitadi, Sudurpashchim",
    "altitude": "1,800 m",
    "badge": "Hand-picked",
    "short": "Sun-dried hill timur with citrus-floral heat that numbs gently.",
    "description": "Picked by hand from thorny wild trees in the far west, then sun-dried on woven mats. The husks are citrus-bright and leave a soft, electric tingle — grind them fresh over fried potatoes, pickles or grilled fish.",
    "notes": [
      "Wild-harvested, hand-picked",
      "Sun-dried, no colour added",
      "Whole husks, not powder",
      "Resealable pouch"
    ],
    "featured": true
  },
  {
    "id": "buckwheat",
    "name": "Phapar Buckwheat Flour",
    "category": "grains",
    "unit": "1 kg cloth bag",
    "price": 29000,
    "image": "buckwheat.jpg",
    "origin": "Mustang, Gandaki",
    "altitude": "2,800 m",
    "badge": "Stone-milled",
    "short": "Whole stone-milled buckwheat for roti, pancakes and dhindo.",
    "description": "Grown in the high, dry fields of Mustang and milled whole on stone, so the flour keeps its dark flecks and its faint, pleasing bitterness. It has no gluten to speak of — treat it gently, rest the batter, and cook it a little slower than wheat.",
    "notes": [
      "Whole grain, stone-milled",
      "High-altitude Mustang crop",
      "Naturally gluten-free",
      "Milled in small batches"
    ],
    "featured": true
  }
];
