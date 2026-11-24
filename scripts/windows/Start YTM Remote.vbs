' Starts YTM Remote in the background (no console window).
' If it is already running, only the setup page is opened.
' "/background" (used by autostart) starts it without opening the setup page.
Option Explicit
Dim fso, shell, dir, cmd, openArg
Set fso = CreateObject("Scripting.FileSystemObject")
Set shell = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
openArg = " --open"
If WScript.Arguments.Count > 0 Then
  If LCase(WScript.Arguments(0)) = "/background" Then openArg = ""
End If
cmd = """" & dir & "\node.exe"" """ & dir & "\app\server.cjs""" & openArg
shell.CurrentDirectory = dir
shell.Run cmd, 0, False
