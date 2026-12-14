Option Explicit
Dim shell, fs, root, executable, result
Set shell = CreateObject("WScript.Shell")
Set fs = CreateObject("Scripting.FileSystemObject")
root = fs.GetParentFolderName(fs.GetParentFolderName(WScript.ScriptFullName))
shell.CurrentDirectory = root
executable = WScript.Arguments(0)
result = shell.Run("""" & executable & """ --import tsx global-engine/server.ts", 0, True)
WScript.Quit result
