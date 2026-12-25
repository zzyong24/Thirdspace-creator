# 在出现问题的账号组中运行。仅查询最近的对话任务，不发送消息、不修改任何设置。
$ErrorActionPreference = 'Stop'
$oldEncoding = [Console]::OutputEncoding
try {
    [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
    $cli = (Get-Command creatoros -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if (!$cli) { $cli = Join-Path $env:LOCALAPPDATA 'CreatorOS\bin\creatoros.cmd' }
    if (!(Test-Path -LiteralPath $cli -PathType Leaf)) { throw 'CLI_MISSING' }

    function Read-CreatorResponse([string[]]$Arguments, [object]$Payload) {
        if ($null -eq $Payload) {
            $raw = & $cli @Arguments 2>$null
        } else {
            $raw = $Payload | ConvertTo-Json -Depth 5 -Compress | & $cli @Arguments 2>$null
        }
        $result = ($raw -join "`n") | ConvertFrom-Json
        if ($result.ok -ne $true) {
            if ($result.error.code -cin @('ACCESS_DISABLED','CONNECTION_EXPIRED','CLI_ACCESS_DENIED','ACCOUNT_REQUIRED','GROUP_REQUIRED')) {
                throw $result.error.code
            }
            throw 'CLI_UNAVAILABLE'
        }
        return $result
    }

    $null = Read-CreatorResponse @('--version')
    if ((Read-CreatorResponse @('help')).usage -notlike 'creatoros *') { throw 'CLI_UNAVAILABLE' }
    if (!(Read-CreatorResponse @('status')).connected) { throw 'CLI_UNAVAILABLE' }
    if (!(Read-CreatorResponse @('access','status')).enabled) { throw 'ACCESS_DISABLED' }
    $operations = (Read-CreatorResponse @('operations','list')).operations
    $operation = 'ai.tasks.list'
    if ($operation -notin $operations.operation) { throw 'VERSION_UNSUPPORTED' }
    $spec = Read-CreatorResponse @('operations','describe',$operation)
    if ($spec.effect -ne 'read' -or $spec.confirmation -ne 'none' -or !$spec.inputSchema.properties.query.properties.taskType -or !$spec.outputSchema.properties.errorCode) {
        throw 'VERSION_UNSUPPORTED'
    }
    $groups = @((Read-CreatorResponse @('groups','list')).data | Where-Object { $_.status -ne 'archived' })
    if (!$groups.Count) { throw 'GROUP_REQUIRED' }
    if ($groups.Count -eq 1) {
        $group = $groups[0].id
    } else {
        for ($i = 0; $i -lt $groups.Count; $i++) {
            Write-Host ($i + 1) ($groups[$i].name -replace '[\x00-\x1f\x7f]', '')
        }
        $number = Read-Host '输入出现问题的账号组序号。只需回传最后的结果表'
        if ($number -notmatch '^[1-9][0-9]{0,4}$' -or [int]$number -gt $groups.Count) { throw 'GROUP_REQUIRED' }
        $group = $groups[([int]$number - 1)].id
    }
    if ($group -cnotmatch '^[A-Za-z0-9_-]{1,160}$') { throw 'GROUP_REQUIRED' }
    $tasks = (Read-CreatorResponse @('call',$operation,'--group',$group,'--input','-') @{query=@{taskType='copilot.assist';page=1;pageSize=10}}).data
    $codes = @('CODEX_WORKSPACE_UNSAFE','CODEX_SESSION_PRECHECK_REJECTED','CODEX_LOGIN_REQUIRED','CODEX_RUNTIME_UNAVAILABLE','CODEX_HOST_FAILED',
        'CODEX_TURN_RESULT_UNKNOWN','CODEX_PRECHECK_RESULT_UNKNOWN','CODEX_VERSION_UNSUPPORTED','CODEX_STATUS_UNAVAILABLE',
        'CODEX_TOOL_SCHEMA_EXHAUSTED','CODEX_MODEL_AUTH_REQUIRED','CODEX_MODEL_ACCESS_DENIED','STRUCTURED_OUTPUT_INVALID',
        'MODEL_AUTHORITY_CHANGED','MODEL_ROUTE_IDENTITY_CHANGED','MODEL_CREDENTIAL_UNAVAILABLE','MODEL_NOT_CONFIGURED',
        'AI_CREDIT_EXHAUSTED','CHANNEL_MODEL_PAYMENT_REQUIRED','MODEL_REQUEST_BUILD_FAILED','MODEL_RESULT_UNKNOWN',
        'RETRY_BUDGET_EXHAUSTED','GENERATION_RECOVERY_EXHAUSTED','STALE_WORKSPACE_MEMBERSHIP','SYSTEM_UPGRADED',
        'CHAT_WORKER_INPUT_UNAVAILABLE','MODEL_WORKER_RUN_INTERRUPTED','EXECUTION_DEADLINE',
        'MODEL_CAPABILITY_MISMATCH','CALL_RESULT_UNKNOWN','CHAT_LEGACY_RUNTIME_UPGRADE_REQUIRED')
    $rows = foreach ($task in $tasks) {
        if ($task.groupId -cne $group -or $task.taskType -cne 'copilot.assist') { throw 'SCOPE_MISMATCH' }
        $status = if ($task.runtimeStatus) { $task.runtimeStatus } else { $task.status }
        if ($status -cnotin @('queued','running','failed','succeeded','cancelled','waiting_user','paused','blocked','unknown_result','retry_wait','partial','cancel_requested','pause_requested')) { $status = 'other' }
        $code = [string]$task.errorCode
        if (!$code) { $code = '-' }
        elseif ($code -cnotin $codes -and $code -cnotmatch '^(http_[45][0-9]{2}|auth_40[13])$') { $code = 'other' }
        [pscustomobject]@{Time=([DateTimeOffset]$task.requestedAt).ToLocalTime().ToString('MM-dd HH:mm:ss');Status=$status;Code=$code}
    }
    if ($rows) { $rows | Format-Table -AutoSize } else { Write-Host '该账号组未查到对话任务。' }
} catch {
    $reason = $_.Exception.Message
    if ($reason -cnotin @('CLI_MISSING','ACCESS_DISABLED','CONNECTION_EXPIRED','CLI_ACCESS_DENIED','ACCOUNT_REQUIRED','GROUP_REQUIRED','CLI_UNAVAILABLE','VERSION_UNSUPPORTED','SCOPE_MISMATCH')) { $reason = 'READ_FAILED' }
    Write-Host "未能读取任务，请确认软件正在运行并已选中出错的账号组。($reason)"
} finally {
    [Console]::OutputEncoding = $oldEncoding
}
