; The summary engine (llama-helper) can outlive Minuet when a summary is stuck, which locks its file and makes
; an upgrade fail with "Error opening file for writing". Close any copies before files are copied or removed.
!macro MINUET_STOP_HELPERS
  nsExec::Exec 'taskkill /F /T /IM llama-helper.exe'
  Pop $0
  nsExec::Exec 'taskkill /F /T /IM llama-helper-gpu.exe'
  Pop $0
  Sleep 800
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro MINUET_STOP_HELPERS
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro MINUET_STOP_HELPERS
!macroend
