param(
    [int]$Port = 8787,
    [string]$BindHost = "127.0.0.1"
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$dist = Join-Path $root "dist"

if (-not (Test-Path $dist)) {
    throw "dist/ not found. Run scripts/build-web.ps1 first."
}

$mimeTypes = @{
    ".html"        = "text/html; charset=utf-8"
    ".js"          = "application/javascript; charset=utf-8"
    ".mjs"         = "application/javascript; charset=utf-8"
    ".css"         = "text/css; charset=utf-8"
    ".wasm"        = "application/wasm"
    ".wgsl"        = "text/plain; charset=utf-8"
    ".webmanifest" = "application/manifest+json; charset=utf-8"
    ".json"        = "application/json; charset=utf-8"
    ".svg"         = "image/svg+xml"
    ".png"         = "image/png"
    ".ico"         = "image/x-icon"
    ".csv"         = "text/csv; charset=utf-8"
}

$listener = New-Object System.Net.HttpListener
$prefix = "http://${BindHost}:${Port}/"
$listener.Prefixes.Add($prefix)
$listener.Start()
Write-Host "[bloodsheet] Serving $dist at $prefix (Ctrl+C to stop)"

try {
    while ($listener.IsListening) {
        $ctx = $listener.GetContext()
        $reqPath = $ctx.Request.Url.AbsolutePath
        if ($reqPath -eq "/") { $reqPath = "/index.html" }
        $rel = $reqPath.TrimStart("/").Replace("/", [System.IO.Path]::DirectorySeparatorChar)
        $full = [System.IO.Path]::GetFullPath((Join-Path $dist $rel))
        $distFull = [System.IO.Path]::GetFullPath($dist)

        if (-not $full.StartsWith($distFull, [System.StringComparison]::OrdinalIgnoreCase) -or -not (Test-Path $full -PathType Leaf)) {
            $ctx.Response.StatusCode = 404
            $bytes = [System.Text.Encoding]::UTF8.GetBytes("Not Found")
            $ctx.Response.ContentType = "text/plain; charset=utf-8"
            $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
            $ctx.Response.Close()
            continue
        }

        $ext = [System.IO.Path]::GetExtension($full).ToLowerInvariant()
        $ctx.Response.ContentType = if ($mimeTypes.ContainsKey($ext)) { $mimeTypes[$ext] } else { "application/octet-stream" }
        $ctx.Response.Headers["Cache-Control"] = "no-store"
        $ctx.Response.Headers["X-Content-Type-Options"] = "nosniff"
        $ctx.Response.Headers["Referrer-Policy"] = "no-referrer"
        $bytes = [System.IO.File]::ReadAllBytes($full)
        $ctx.Response.ContentLength64 = $bytes.Length
        $ctx.Response.OutputStream.Write($bytes, 0, $bytes.Length)
        $ctx.Response.Close()
    }
}
finally {
    $listener.Stop()
    $listener.Close()
}
