import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import axios from "axios";
import * as cheerio from "cheerio";
// @ts-expect-error Types out of date for archiver v8
import { ZipArchive } from "archiver";
import fs from "fs";

// Cache/utility to fetch resources with retry and user-agent
const fetchResource = async (url: string, responseType: "arraybuffer" | "text" = "arraybuffer", retries = 2) => {
  for (let i = 0; i < retries; i++) {
    try {
      const response = await axios.get(url, {
        responseType,
        timeout: 8000,
        headers: {
          "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
        },
        maxRedirects: 5,
      });
      return response.data;
    } catch (err) {
      if (i === retries - 1) {
        console.warn(`Failed to fetch ${url}`);
        return null; // Return null on final failure
      }
      // wait before retry (exponential backoff)
      await new Promise(res => setTimeout(res, 1000 * (i + 1)));
    }
  }
};

function resolveAbsoluteUrl(href: string, base: string) {
  try {
    return new URL(href, base).href;
  } catch {
    return null;
  }
}

// Aggressive cleanup of Wayback Machine injections
function removeWaybackInjections($: cheerio.CheerioAPI) {
  $("#wm-ipp-base").remove();
  $("#wm-ipp-print").remove();
  $("#_wbh").remove();
  $("#donotindexthis").remove();
  $(".wb-autocomplete-suggestions").remove();
  
  // Remove Wayback scripts
  $("script").each((_, el) => {
    const src = $(el).attr("src");
    const content = $(el).html() || "";
    if (
      (src && src.includes("archive.org/includes")) ||
      (src && src.includes("wombat.js")) ||
      content.includes("__wm.rw") ||
      content.includes("wayback")
    ) {
      $(el).remove();
    }
  });

  // Remove Wayback styles
  $("link[rel='stylesheet']").each((_, el) => {
    const href = $(el).attr("href") || "";
    if (href.includes("archive.org/includes")) {
      $(el).remove();
    }
  });
}

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  // API Route: Get available snapshots
  app.get("/api/snapshots", async (req, res) => {
    try {
      const { url } = req.query;
      if (!url) return res.status(400).json({ error: "URL is required" });

      const cdxUrl = `http://web.archive.org/cdx/search/cdx?url=${encodeURIComponent(
        url as string
      )}&output=json&fl=timestamp,original,statuscode,digest,mimetype&filter=statuscode:200`;

      const response = await axios.get(cdxUrl);
      const data = response.data;

      if (!Array.isArray(data) || data.length <= 1) {
        return res.json([]);
      }

      const headers = data[0];
      const snapshots = data.slice(1).map((row: any[]) => {
        const obj: Record<string, string> = {};
        row.forEach((val, index) => {
          obj[headers[index]] = val;
        });
        return obj;
      });

      res.json(snapshots.reverse()); // Latest first
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Failed to fetch snapshots from Wayback Machine" });
    }
  });

  // API Route: Rebuild and export as ZIP
  app.post("/api/rebuild/export", async (req, res) => {
    const { url, timestamp } = req.body;
    if (!url || !timestamp) return res.status(400).json({ error: "URL and timestamp are required" });

    // Try id_ first, then try standard url if it fails
    let htmlContent: string | null = null;
    let fallbackUsed = false;
    
    htmlContent = await fetchResource(`http://web.archive.org/web/${timestamp}id_/${url}`, "text");
    if (!htmlContent || typeof htmlContent !== "string" || !htmlContent.toLowerCase().includes("html")) {
      htmlContent = await fetchResource(`http://web.archive.org/web/${timestamp}/${url}`, "text");
      fallbackUsed = true;
    }

    try {
      if (!htmlContent) {
        return res.status(404).json({ error: "Snapshot content could not be retrieved" });
      }

      const $ = cheerio.load(htmlContent as string);
      
      removeWaybackInjections($);
      
      const archive = new ZipArchive({ zlib: { level: 9 } });
      
      // Set the proper headers for ZIP download
      res.attachment(`rebuilt_site_${timestamp}.zip`);
      res.setHeader("Content-Type", "application/zip");
      res.flushHeaders(); // Force headers to be sent immediately
      archive.pipe(res);

      // Append a small file immediately to start sending bytes and prevent 504 Gateway Timeout
      archive.append("Repacked site from Wayback Machine using Wayback Restorer.\n", { name: "README.txt" });

      const assetsToDownload: { originalSrc: string; absoluteUrls: string[]; localPath: string; element: any; attribute: string }[] = [];

      // Helper to process elements uniformly
      const processElements = (selector: string, attribute: string, folder: string) => {
        $(selector).each((_, el) => {
          const src = $(el).attr(attribute);
          if (src && !src.startsWith("data:")) {
            const absoluteOriginal = resolveAbsoluteUrl(src, url);
            if (absoluteOriginal) {
              const fileName = path.basename(new URL(absoluteOriginal).pathname) || "index";
              const cleanFileName = fileName.replace(/[^a-zA-Z0-9.-]/g, "_");
              const uniqueName = `${folder}/${Date.now()}_${Math.random().toString(36).substring(7)}_${cleanFileName}`;
              
              // We replace the source to our local directory
              $(el).attr(attribute, uniqueName);
              
              // Try both id_ and standard url for asset downloads
              const waybackAssetUrl = `http://web.archive.org/web/${timestamp}id_/${absoluteOriginal}`;
              const waybackAssetUrlFallback = `http://web.archive.org/web/${timestamp}/${absoluteOriginal}`;
              assetsToDownload.push({
                originalSrc: src,
                absoluteUrls: [waybackAssetUrl, waybackAssetUrlFallback],
                localPath: uniqueName,
                element: el,
                attribute
              });
            }
          }
        });
      };

      // Identify images, scripts, stylesheets
      processElements("img", "src", "assets/images");
      processElements("link[rel='stylesheet']", "href", "assets/css");
      processElements("script[src]", "src", "assets/js");
      processElements("source", "src", "assets/media");
      processElements("video", "poster", "assets/images");

      // Handle simple inline styles with backgrounds
      $("[style*='url(']").each((_, el) => {
        const style = $(el).attr("style");
        if (style) {
           const match = style.match(/url\(['"]?(.*?)['"]?\)/);
           if (match && match[1] && !match[1].startsWith("data:")) {
              const src = match[1];
              const absoluteOriginal = resolveAbsoluteUrl(src, url);
              if (absoluteOriginal) {
                const fileName = path.basename(new URL(absoluteOriginal).pathname) || "bg";
                const cleanFileName = fileName.replace(/[^a-zA-Z0-9.-]/g, "_");
                const uniqueName = `assets/images/${Date.now()}_${Math.random().toString(36).substring(7)}_${cleanFileName}`;
                
                $(el).attr("style", style.replace(match[0], `url('${uniqueName}')`));
                
                const waybackAssetUrl = `http://web.archive.org/web/${timestamp}id_/${absoluteOriginal}`;
                const waybackAssetUrlFallback = `http://web.archive.org/web/${timestamp}/${absoluteOriginal}`;
                assetsToDownload.push({
                  originalSrc: src,
                  absoluteUrls: [waybackAssetUrl, waybackAssetUrlFallback],
                  localPath: uniqueName,
                  element: el,
                  attribute: "style-url-placeholder" // Custom marker not strictly used for restoring
                });
              }
           }
        }
      });

      // Replace standard internal links to point to the actual original URLs, not Wayback URLs
      $("a").each((_, el) => {
         let href = $(el).attr("href");
         if (!href) return;
         
         // Extract original URL if it's a Wayback link
         if (href.includes("web.archive.org/web/")) {
            const match = href.match(/web\.archive\.org\/web\/\d+(?:im_|id_|js_|cs_)?\/(.*)/);
            if (match && match[1]) {
                href = match[1];
            }
         }
         
         // Make relative URLs absolute to the original domain
         if (!href.startsWith("http") && !href.startsWith("mailto:") && !href.startsWith("javascript:") && !href.startsWith("#") && !href.startsWith("data:")) {
             const absoluteOriginal = resolveAbsoluteUrl(href, url);
             if (absoluteOriginal) {
                $(el).attr("href", absoluteOriginal);
             } else {
                $(el).attr("href", href);
             }
         } else {
             $(el).attr("href", href);
         }
      });

      // Remove Wayback machine injections just in case they slipped through
      removeWaybackInjections($);
      
      // We limit downloads to avoid timing out the Express server (increase to 150 for better completeness but batch wisely)
      const downloadLimit = Math.min(assetsToDownload.length, 150);
      
      // Concurrently download assets with Promise.all and append to ZIP
      // Download in batches of 15 to avoid overwhelming connections
      const BATCH_SIZE = 15;
      for (let i = 0; i < downloadLimit; i += BATCH_SIZE) {
        const batch = assetsToDownload.slice(i, i + BATCH_SIZE);
        await Promise.all(batch.map(async (asset) => {
          let buffer = await fetchResource(asset.absoluteUrls[0], "arraybuffer", 1);
          if (!buffer) {
             buffer = await fetchResource(asset.absoluteUrls[1], "arraybuffer", 1);
          }
          if (buffer) {
            archive.append(Buffer.from(buffer as any), { name: asset.localPath });
          } else {
            // Restore original URL in HTML if download fails
            if (asset.attribute === "style-url-placeholder") {
               const style = $(asset.element).attr("style");
               if (style) {
                 $(asset.element).attr("style", style.replace(`url('${asset.localPath}')`, `url('${asset.originalSrc}')`));
               }
            } else {
               $(asset.element).attr(asset.attribute, asset.originalSrc);
            }
          }
        }));
      }

      // Add the modified HTML as inside the ZIP
      archive.append($.html(), { name: "index.html" });

      await archive.finalize();
    } catch (error) {
      console.error("Export error", error);
      if (!res.headersSent) {
        res.status(500).json({ error: "Failed to generate export" });
      }
    }
  });

  // API Route: Preview HTML directly (rewrites assets to use Wayback absolute URLs)
  app.post("/api/preview", async (req, res) => {
    const { url, timestamp } = req.body;
    if (!url || !timestamp) return res.status(400).json({ error: "URL and timestamp are required" });

    let htmlContent: string | null = null;
    let fallbackUsed = false;

    htmlContent = await fetchResource(`http://web.archive.org/web/${timestamp}id_/${url}`, "text");
    if (!htmlContent || typeof htmlContent !== "string" || !htmlContent.toLowerCase().includes("html")) {
      htmlContent = await fetchResource(`http://web.archive.org/web/${timestamp}/${url}`, "text");
      fallbackUsed = true;
    }
    
    try {
      if (!htmlContent) return res.status(404).json({ error: "HTML not found" });

      const $ = cheerio.load(htmlContent as string);

      removeWaybackInjections($);

      // Add base tag so relative URLs work without manual rewrites. Point to the non-id version so relative links resolve appropriately.
      $("head").prepend(`<base href="https://web.archive.org/web/${timestamp}/${url}">`);

      const rewriteToWayback = (selector: string, attribute: string) => {
        $(selector).each((_, el) => {
          const src = $(el).attr(attribute);
          // Only rewrite if it's not a data URL and not an absolute URL
          if (src && !src.startsWith("data:") && src.startsWith("/")) {
            const absoluteOriginal = resolveAbsoluteUrl(src, url);
            if (absoluteOriginal) {
               $(el).attr(attribute, `https://web.archive.org/web/${timestamp}id_/${absoluteOriginal}`);
            }
          }
        });
      };

      rewriteToWayback("img", "src");
      rewriteToWayback("link[rel='stylesheet']", "href");
      rewriteToWayback("script[src]", "src");

      // Strip typical injections if present
      removeWaybackInjections($);
      
      // Also intercept link clicks inside iframe so they don't navigate
      $("head").append(`<script>
         document.addEventListener('click', function(e) {
            const a = e.target.closest('a');
            if (a) { e.preventDefault(); alert('Navigation disabled in preview mode.'); }
         });
      </script>`);

      res.send($.html());
    } catch (error) {
      console.error(error);
      res.status(500).json({ error: "Preview engine failed" });
    }
  });

  // Vite middleware for development
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
