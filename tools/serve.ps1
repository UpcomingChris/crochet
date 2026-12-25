# Tiny local web server for testing the Crochet Tracker on this PC.
# Usage: powershell -ExecutionPolicy Bypass -File tools\serve.ps1   then open http://localhost:8765/
param([int]$Port = 8765, [string]$Root = (Join-Path $PSScriptRoot '..'))
$Root = (Resolve-Path $Root).Path.TrimEnd('\') + '\'
$types = @{
  '.html' = 'text/html; charset=utf-8'; '.js' = 'text/javascript; charset=utf-8'; '.mjs' = 'text/javascript; charset=utf-8'
  '.css' = 'text/css; charset=utf-8'; '.json' = 'application/json'; '.webmanifest' = 'application/manifest+json'
  '.svg' = 'image/svg+xml'; '.png' = 'image/png'; '.ico' = 'image/x-icon'; '.pdf' = 'application/pdf'
}
$l = [System.Net.HttpListener]::new()
$l.Prefixes.Add("http://localhost:$Port/")
$l.Prefixes.Add("http://127.0.0.1:$Port/")
$l.Start()
Write-Host "Serving $Root on http://localhost:$Port/"
while ($l.IsListening) {
  $c = $l.GetContext()
  try {
    $p = [Uri]::UnescapeDataString($c.Request.Url.AbsolutePath.TrimStart('/'))
    if ($p -eq '') { $p = 'index.html' }
    $f = [IO.Path]::GetFullPath((Join-Path $Root $p))
    if (-not $f.StartsWith($Root) -or -not (Test-Path -LiteralPath $f -PathType Leaf)) {
      $c.Response.StatusCode = 404
      $b = [Text.Encoding]::UTF8.GetBytes('Not found')
    } else {
      $b = [IO.File]::ReadAllBytes($f)
      $ct = $types[[IO.Path]::GetExtension($f).ToLower()]
      if (-not $ct) { $ct = 'application/octet-stream' }
      $c.Response.ContentType = $ct
    }
    $c.Response.Headers.Add('Cache-Control', 'no-cache')
    $c.Response.OutputStream.Write($b, 0, $b.Length)
  } catch { Write-Host $_ } finally { $c.Response.Close() }
}
