# Test-only loopback service. HTTP.sys performs the Windows handshake.
$ErrorActionPreference = 'Stop'
$listener = [Net.HttpListener]::new()
$listener.Prefixes.Add('http://localhost:' + $env:DEVOPS_TEST_PORT + '/')
$listener.AuthenticationSchemes = [Net.AuthenticationSchemes]::IntegratedWindowsAuthentication
$currentUser = [Security.Principal.WindowsIdentity]::GetCurrent().User
$item = @{
  id = 42
  rev = 5
  fields = @{
    'System.TeamProject' = 'Product A'
    'System.WorkItemType' = 'Task'
    'System.State' = 'Active'
    'System.Title' = 'Windows SSO'
  }
}
try {
  $listener.Start()
  [Console]::WriteLine('ready')
  while ($listener.IsListening) {
    $context = $listener.GetContext()
    $request = $context.Request
    $response = $context.Response
    $result = @{}
    if (!$request.IsAuthenticated -or !$currentUser.Equals($context.User.Identity.User)) {
      $response.StatusCode = 403
    } elseif ($request.QueryString['api-version'] -ne '7.0' -or
              $request.Headers['X-TFS-FedAuthRedirect'] -ne 'Suppress') {
      $response.StatusCode = 400
    } else {
      $reader = [IO.StreamReader]::new($request.InputStream, [Text.Encoding]::UTF8)
      $body = $reader.ReadToEnd()
      $path = [Uri]::UnescapeDataString($request.Url.AbsolutePath)
      switch ($request.HttpMethod + ' ' + $path) {
        'POST /tfs/DefaultCollection/Product A/_apis/wit/wiql' {
          if (!(ConvertFrom-Json $body).query) { $response.StatusCode = 400 }
          $result = @{workItems = @(@{id = 42})}
        }
        'GET /tfs/DefaultCollection/Product A/_apis/wit/workitems' { $result = @{value = @($item)} }
        'GET /tfs/DefaultCollection/Product A/_apis/wit/workitems/42' { $result = $item }
        'PATCH /tfs/DefaultCollection/Product A/_apis/wit/workitems/42' {
          $patch = ConvertFrom-Json $body
          if ($request.ContentType -notlike 'application/json-patch+json*' -or
              $patch[0].value -ne $item.rev -or $patch[1].path -ne '/fields/System.History') {
            $response.StatusCode = 400
          } else {
            $item.rev++
            $item.fields['System.Title'] = $patch[1].value
            $result = $item
          }
        }
        'GET /tfs/DefaultCollection/Product A/_apis/wit/workitems/43' {
          $response.Redirect('http://localhost:' + $env:DEVOPS_TEST_PORT + '/other')
        }
        'GET /tfs/DefaultCollection/Product A/_apis/wit/workitems/44' { $response.StatusCode = 403 }
        default { $response.StatusCode = 404 }
      }
    }
    $bytes = [Text.Encoding]::UTF8.GetBytes((ConvertTo-Json $result -Depth 8 -Compress))
    $response.ContentType = 'application/json'
    $response.ContentLength64 = $bytes.Length
    $response.OutputStream.Write($bytes,0,$bytes.Length)
    $response.Close()
  }
} finally {
  $listener.Close()
}
