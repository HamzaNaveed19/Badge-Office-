# Re-record the demo company's runs through the organisers' LiteLLM gateway, once.
#
#   powershell -ExecutionPolicy Bypass -File scripts/rerecord.ps1
#   powershell -ExecutionPolicy Bypass -File scripts/rerecord.ps1 -Jobs refund-agent
#
# The key is typed at a hidden prompt and held only in this process's environment
# for the runs below; it is never written to a file or to the shell history, and it
# is removed when the script ends. .env.local is not changed: the values set here
# win over it for these runs only.

param(
  [string[]]$Jobs = @('refund-agent', 'invoice-agent', 'release-agent'),
  [string]$BaseUrl = 'https://apissidevbuddy-qa.ssidecisions.com/litellm/v1',
  [string]$Model = 'claude-sonnet-5-5',
  [string]$FastModel = 'claude-haiku',
  # Only find out why the Rogue Twin gets empty replies (three calls); record nothing.
  [switch]$Probe
)

$ErrorActionPreference = 'Stop'
# -File passes "-Jobs a,b" as one string.
$Jobs = @($Jobs | ForEach-Object { $_ -split ',' } | Where-Object { $_ })
Set-Location (Split-Path -Parent $PSScriptRoot)

$secure = Read-Host -AsSecureString 'LiteLLM API key (hidden, used for this run only)'
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
$names = @('LITELLM_BASE_URL', 'LITELLM_API_KEY', 'LITELLM_MODEL', 'LITELLM_MODEL_FAST', 'LITELLM_FALLBACK_MODELS', 'LLM_REASONING_EFFORT', 'LLM_PROVIDER', 'MAX_LLM_CALLS_PER_RUN', 'LLM_TIMEOUT_MS')
$kept = @()
$failed = @()

try {
  $env:LITELLM_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  if (-not $env:LITELLM_API_KEY) { throw 'No key was entered.' }
  $env:LITELLM_BASE_URL = $BaseUrl
  $env:LITELLM_MODEL = $Model
  $env:LITELLM_MODEL_FAST = $FastModel
  # The Groq-only settings in .env.local must not reach this gateway. An empty
  # value would be dropped by PowerShell, so these hold values that read as none.
  $env:LITELLM_FALLBACK_MODELS = ','
  $env:LLM_REASONING_EFFORT = ' '
  $env:LLM_PROVIDER = 'litellm'
  $env:MAX_LLM_CALLS_PER_RUN = '60'
  $env:LLM_TIMEOUT_MS = '90000'

  Write-Host "`n== Checking the gateway ==" -ForegroundColor Cyan
  foreach ($m in @($Model, $FastModel)) {
    $body = @{ model = $m; max_tokens = 5; messages = @(@{ role = 'user'; content = 'Reply with the single word: ready' }) } | ConvertTo-Json -Depth 4
    try {
      $reply = Invoke-RestMethod -Method Post -Uri "$BaseUrl/chat/completions" -Headers @{ Authorization = "Bearer $env:LITELLM_API_KEY" } -ContentType 'application/json' -Body $body -TimeoutSec 60
      Write-Host "  $m answers: $($reply.choices[0].message.content)"
    } catch {
      $code = $_.Exception.Response.StatusCode.value__
      throw "$m did not answer (HTTP $code), so nothing was recorded. Check the key and the model name."
    }
  }

  # npm prints warnings on stderr; they must not stop the script.
  $ErrorActionPreference = 'Continue'
  if ($Probe) {
    Write-Host "`n== Probing the Rogue Twin ==" -ForegroundColor Cyan
    npx tsx scripts/probe-rogue.ts
    $Jobs = @()
  }
  foreach ($job in $Jobs) {
    Write-Host "`n== Recording $job ==" -ForegroundColor Cyan
    npm run record-run -- --job $job --quiet
    if ($LASTEXITCODE -eq 0) { $kept += $job } else { $failed += $job }
  }
}
finally {
  foreach ($n in $names) { Remove-Item "Env:$n" -ErrorAction SilentlyContinue }
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  Remove-Variable secure, bstr -ErrorAction SilentlyContinue
  Write-Host "`nThe key has been removed from this session." -ForegroundColor DarkGray
}

if ($Probe) { exit 0 }
Write-Host "`nRecorded: $(if ($kept) { $kept -join ', ' } else { 'none' })" -ForegroundColor Green
if ($failed) {
  Write-Host "Not kept: $($failed -join ', '). The old recording of each is untouched. Run again with -Jobs $($failed -join ',')" -ForegroundColor Yellow
  exit 1
}
