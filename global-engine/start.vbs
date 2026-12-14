Option Explicit
Dim shell, web, online, attempt
Set shell = CreateObject("WScript.Shell")
Function IsOnline()
  On Error Resume Next
  Set web = CreateObject("MSXML2.ServerXMLHTTP.6.0")
  web.setTimeouts 500, 500, 500, 1000
  web.Open "GET", "http://127.0.0.1:3116/api/health", False
  web.Send
  IsOnline = False
  If Err.Number = 0 Then IsOnline = (web.Status = 200)
  Err.Clear
End Function
If Not IsOnline() Then
  shell.Run "schtasks.exe /Run /TN AGICO-Global-Customer-Workbench", 0, True
  For attempt = 1 To 30
    WScript.Sleep 400
    If IsOnline() Then Exit For
  Next
End If
shell.Run "http://127.0.0.1:3116/", 1, False
