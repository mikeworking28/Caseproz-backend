/**
 * Finds active products whose base price is missing or <= 0 (these render as "KES 0").
 *
 *   node fix-zero-prices.js           -> dry run, only prints what it found
 *   node fix-zero-prices.js --apply   -> sets price to the cheapest variant price where one exists
 *
 * Products with no usable price anywhere are only listed; set those by hand in admin.
 * Uses updateOne so legacy documents are not blocked by schema validation.
 */
const mongoose = require('mongoose');
const dotenv = require('dotenv');

dotenv.config();

const Product = require('./models/Product');

const APPLY = process.argv.includes('--apply');

(async () => {
  try {
    await mongoose.connect(process.env.MONGO_URI);

    const products = await Product.find({
      isActive: true,
      $or: [{ price: { $exists: false } }, { price: null }, { price: { $lte: 0 } }],
    }).lean();

    console.log(`Active products with missing/zero price: ${products.length}\n`);

    let fixable = 0;
    let manual = 0;

    for (const p of products) {
      const variantPrices = (p.variants || [])
        .map((v) => Number(v.price))
        .filter((n) => Number.isFinite(n) && n > 0);

      if (variantPrices.length > 0) {
        const minPrice = Math.min(...variantPrices);
        fixable += 1;
        console.log(`FIXABLE  ${p.name}  (brand: ${p.brand || '-'})  price ${p.price} -> ${minPrice}`);
        if (APPLY) {
          await Product.updateOne({ _id: p._id }, { $set: { price: minPrice } });
        }
      } else {
        manual += 1;
        console.log(`MANUAL   ${p.name}  (brand: ${p.brand || '-'})  slug: ${p.slug}  -> no price on product or variants`);
      }
    }

    console.log(`\nFixable from variants: ${fixable}${APPLY ? ' (applied)' : ' (dry run, nothing changed)'}`);
    console.log(`Need manual price:     ${manual}`);
    process.exit(0);
  } catch (err) {
    console.error('Error:', err);
    process.exit(1);
  }
})();
