const DRIVE_ID_RE = /^[a-zA-Z0-9_-]{10,80}$/;

function corsHeaders(extra = {}) {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "Range, Content-Type",
    ...extra,
  };
}

export async function OPTIONS() {
  return new Response(null, { status: 204, headers: corsHeaders() });
}

export async function GET(request) {
  const { searchParams } = new URL(request.url);
  const fileId = (searchParams.get("id") || "").trim();

  if (!DRIVE_ID_RE.test(fileId)) {
    return Response.json(
      { error: "Invalid Google Drive file ID." },
      { status: 400, headers: corsHeaders() }
    );
  }

  const upstreamHeaders = {
    "User-Agent": "Mozilla/5.0 (compatible; RemoveVocalApp/1.0)",
  };
  const range = request.headers.get("range");
  if (range) upstreamHeaders["Range"] = range;

  try {
    // Primary direct Google Drive download endpoint (no interstitial)
    let upstreamUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
    let upstream = await fetch(upstreamUrl, {
      method: "GET",
      headers: upstreamHeaders,
      redirect: "follow",
    });

    // Fallback to uc?export=download if needed
    const ct = (upstream.headers.get("content-type") || "").toLowerCase();
    if (!upstream.ok || ct.includes("text/html")) {
      upstreamUrl = `https://drive.google.com/uc?export=download&confirm=t&id=${encodeURIComponent(fileId)}`;
      upstream = await fetch(upstreamUrl, {
        method: "GET",
        headers: upstreamHeaders,
        redirect: "follow",
      });
    }

    const finalCt = (upstream.headers.get("content-type") || "").toLowerCase();
    if (!upstream.ok || finalCt.includes("text/html")) {
      console.error("Google Drive fetch failed", { fileId, status: upstream.status, contentType: finalCt });
      return Response.json(
        { error: "Unable to stream audio from Google Drive. Make sure the file is shared publicly." },
        { status: 502, headers: corsHeaders() }
      );
    }

    const outHeaders = corsHeaders({
      "Content-Type": finalCt.includes("audio") ? finalCt : "audio/mpeg",
      "Cache-Control": "public, max-age=3600",
      "Accept-Ranges": "bytes",
    });

    const contentLength = upstream.headers.get("content-length");
    if (contentLength) outHeaders["Content-Length"] = contentLength;
    const contentRange = upstream.headers.get("content-range");
    if (contentRange) outHeaders["Content-Range"] = contentRange;

    return new Response(upstream.body, {
      status: upstream.status === 206 ? 206 : 200,
      headers: outHeaders,
    });
  } catch (err) {
    console.error("Error proxying Google Drive audio", { fileId, message: err?.message });
    return Response.json(
      { error: "Failed to download audio from Google Drive." },
      { status: 502, headers: corsHeaders() }
    );
  }
}
