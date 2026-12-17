// Only the OS dictation panel receives microphone input. No user strings in this shortcut.
export function dictationShortcut(hwnd: number) {
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0) throw new Error('Invalid window');
  return [
    "Add-Type -Name VoiceKeys -Namespace JL -MemberDefinition '",
    '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow();',
    '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern void keybd_event(byte key, byte scan, uint flags, System.UIntPtr extra);',
    "' -ErrorAction Stop",
    'if ([JL.VoiceKeys]::GetForegroundWindow().ToInt64() -ne ' + hwnd + ') { exit 2 }',
    'try { [JL.VoiceKeys]::keybd_event(91,0,0,[UIntPtr]::Zero); [JL.VoiceKeys]::keybd_event(72,0,0,[UIntPtr]::Zero) }',
    'finally { [JL.VoiceKeys]::keybd_event(72,0,2,[UIntPtr]::Zero); [JL.VoiceKeys]::keybd_event(91,0,2,[UIntPtr]::Zero) }',
  ].join('\n');
}
