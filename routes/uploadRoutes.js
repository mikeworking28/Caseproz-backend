
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');
const cloudinary = require('cloudinary').v2;

const { protect, admin } = require('../middleware/authMiddleware');

const router = express.Router();

const cloudinaryCloudName = (process.env.CLOUDINARY_CLOUD_NAME || '').trim();
const cloudinaryApiKey = (process.env.CLOUDINARY_API_KEY || '').trim();
const cloudinaryApiSecret = (process.env.CLOUDINARY_API_SECRET || '').trim();

cloudinary.config({
  cloud_name: cloudinaryCloudName,
  api_key: cloudinaryApiKey,
  api_secret: cloudinaryApiSecret,
});

function hasValidCloudinaryConfig() {
  return Boolean(cloudinaryCloudName && cloudinaryApiKey && cloudinaryApiSecret);
}

let cloudinaryEnabled =
  hasValidCloudinaryConfig() && process.env.FORCE_LOCAL_UPLOADS !== 'true';

let cloudinaryDisabledReason = '';

if (!hasValidCloudinaryConfig()) {
  cloudinaryDisabledReason = 'missing env variables';
  console.warn(
    '[upload] Cloudinary disabled: missing CLOUDINARY_* environment variables.'
  );
}

if (process.env.FORCE_LOCAL_UPLOADS === 'true') {
  cloudinaryDisabledReason = 'FORCE_LOCAL_UPLOADS=true';
  console.warn('[upload] Cloudinary disabled by FORCE_LOCAL_UPLOADS=true.');
}

function disableCloudinary(reason) {
  if (!cloudinaryEnabled) return;

  cloudinaryEnabled = false;
  cloudinaryDisabledReason = reason || 'unknown reason';

  console.warn(
    `[upload] Cloudinary disabled. Falling back to local uploads. Reason: ${cloudinaryDisabledReason}`
  );
}

// -----------------------------------------------------------------------------
// Existing product image upload configuration
// -----------------------------------------------------------------------------

const MAX_UPLOAD_SIZE_MB = Number(process.env.MAX_UPLOAD_SIZE_MB || 5);

const MAX_UPLOAD_FILE_SIZE =
  Number.isFinite(MAX_UPLOAD_SIZE_MB) && MAX_UPLOAD_SIZE_MB > 0
    ? Math.floor(MAX_UPLOAD_SIZE_MB * 1024 * 1024)
    : 5 * 1024 * 1024;

const storage = multer.memoryStorage();

function checkFileType(file, cb) {
  const filetypes = /jpg|jpeg|png|webp/;
  const extname = filetypes.test(
    path.extname(file.originalname).toLowerCase()
  );
  const mimetype = filetypes.test(file.mimetype);

  if (extname && mimetype) {
    return cb(null, true);
  }

  cb(new Error('Images only! Allowed formats: jpg, jpeg, png, webp.'));
}

const upload = multer({
  storage,
  limits: {
    fileSize: MAX_UPLOAD_FILE_SIZE,
    files: 1,
  },
  fileFilter: function (req, file, cb) {
    checkFileType(file, cb);
  },
});

const handleMulterUpload = (req, res, next) => {
  upload.single('image')(req, res, (error) => {
    if (!error) {
      return next();
    }

    if (
      error instanceof multer.MulterError &&
      error.code === 'LIMIT_FILE_SIZE'
    ) {
      return res.status(400).json({
        message: `Image is too large. Maximum allowed size is ${Math.floor(
          MAX_UPLOAD_FILE_SIZE / (1024 * 1024)
        )}MB.`,
      });
    }

    return res.status(400).json({
      message: error.message || 'Invalid upload payload',
    });
  });
};

function ensureDir(dirPath) {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

function saveLocally(file) {
  const uploadsRoot = path.join(__dirname, '..', 'uploads');
  const fallbackDir = path.join(uploadsRoot, 'fallback');

  ensureDir(fallbackDir);

  const ext =
    path.extname(file.originalname || '').toLowerCase() || '.jpg';

  const safeExt = ['.jpg', '.jpeg', '.png', '.webp'].includes(ext)
    ? ext
    : '.jpg';

  const filename = `${Date.now()}-${crypto
    .randomBytes(5)
    .toString('hex')}${safeExt}`;

  const fullPath = path.join(fallbackDir, filename);

  fs.writeFileSync(fullPath, file.buffer);

  return `/uploads/fallback/${filename}`;
}

// -----------------------------------------------------------------------------
// Existing product image upload endpoint
// POST /api/upload
// -----------------------------------------------------------------------------

router.post('/', handleMulterUpload, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ message: 'No file uploaded' });
    }

    if (cloudinaryEnabled) {
      const folder =
        process.env.CLOUDINARY_FOLDER || 'ecommerce_products';

      try {
        const result = await new Promise((resolve, reject) => {
          const stream = cloudinary.uploader.upload_stream(
            {
              folder,
              resource_type: 'image',
            },
            (error, uploadResult) => {
              if (error) {
                return reject(error);
              }

              resolve(uploadResult);
            }
          );

          stream.end(req.file.buffer);
        });

        // Return hosted image URL for Product.images.
        return res.send(result.secure_url);
      } catch (cloudinaryError) {
        const message = String(
          cloudinaryError?.message || 'Cloudinary upload failed'
        );

        const code = cloudinaryError?.http_code;

        if (
          code === 401 ||
          /invalid cloud_name|invalid api_key|signature/i.test(message)
        ) {
          disableCloudinary(`${code || 'auth'} ${message}`);
        } else {
          console.warn(
            '[upload] Cloudinary upload failed. Using local fallback for this request.',
            {
              message,
              http_code: code,
            }
          );
        }
      }
    }

    // Existing product upload fallback remains unchanged.
    const localUrl = saveLocally(req.file);

    if (cloudinaryDisabledReason) {
      res.set('x-upload-storage', 'local-fallback');
    }

    return res.send(localUrl);
  } catch (error) {
    console.error('Image upload error:', error);

    return res.status(500).json({
      message: 'Image upload failed',
      error: error.message,
      hint:
        'Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, and CLOUDINARY_API_SECRET correctly, or use local fallback uploads.',
    });
  }
});

// -----------------------------------------------------------------------------
// Hero banner media upload configuration
// -----------------------------------------------------------------------------

const MAX_HERO_UPLOAD_SIZE_MB = Number(
  process.env.MAX_HERO_UPLOAD_SIZE_MB || 50
);

const MAX_HERO_UPLOAD_FILE_SIZE =
  Number.isFinite(MAX_HERO_UPLOAD_SIZE_MB) &&
  MAX_HERO_UPLOAD_SIZE_MB > 0
    ? Math.floor(MAX_HERO_UPLOAD_SIZE_MB * 1024 * 1024)
    : 50 * 1024 * 1024;

const heroMediaUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_HERO_UPLOAD_FILE_SIZE,
    files: 1,
  },
  fileFilter: (req, file, cb) => {
    const allowedTypes = {
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.png': 'image/png',
      '.webp': 'image/webp',
      '.mp4': 'video/mp4',
      '.webm': 'video/webm',
      '.mov': 'video/quicktime',
    };

    const ext = path.extname(file.originalname || '').toLowerCase();
    const expectedMimeType = allowedTypes[ext];

    if (!expectedMimeType || file.mimetype !== expectedMimeType) {
      return cb(
        new Error(
          'Unsupported file. Use JPG, PNG, WebP, MP4, WebM or MOV.'
        )
      );
    }

    cb(null, true);
  },
});

// -----------------------------------------------------------------------------
// Hero banner media upload endpoint
// POST /api/upload/hero
// Requires an authenticated administrator.
// Expects multipart/form-data with the file field named "media".
// Always uploads to Cloudinary; never uses local disk fallback.
// -----------------------------------------------------------------------------

router.post('/hero', protect, admin, (req, res) => {
  heroMediaUpload.single('media')(req, res, async (uploadError) => {
    if (uploadError) {
      if (
        uploadError instanceof multer.MulterError &&
        uploadError.code === 'LIMIT_FILE_SIZE'
      ) {
        return res.status(400).json({
          message: `File is too large. Maximum allowed size is ${MAX_HERO_UPLOAD_SIZE_MB}MB.`,
        });
      }

      return res.status(400).json({
        message: uploadError.message || 'Invalid media upload',
      });
    }

    try {
      if (!req.file) {
        return res.status(400).json({
          message: 'No media file was uploaded.',
        });
      }

      if (!cloudinaryEnabled) {
        return res.status(503).json({
          message:
            'Hero media uploads require Cloudinary. Check your Cloudinary configuration.',
          reason: cloudinaryDisabledReason || 'Cloudinary is unavailable',
        });
      }

      const isVideo = req.file.mimetype.startsWith('video/');
      const resourceType = isVideo ? 'video' : 'image';

      const folder =
        process.env.CLOUDINARY_HERO_FOLDER ||
        'ecommerce_hero_banners';

      const result = await new Promise((resolve, reject) => {
        const stream = cloudinary.uploader.upload_stream(
          {
            folder,
            resource_type: resourceType,
          },
          (error, uploadResult) => {
            if (error) {
              return reject(error);
            }

            resolve(uploadResult);
          }
        );

        stream.end(req.file.buffer);
      });

      return res.status(201).json({
        url: result.secure_url,
        publicId: result.public_id,
        resourceType: result.resource_type,
        format: result.format,
        bytes: result.bytes,
      });
    } catch (error) {
      console.error('[hero-upload] Cloudinary upload failed:', error);

      return res.status(502).json({
        message: 'Hero media could not be uploaded to Cloudinary.',
      });
    }
  });
});

module.exports = router;
