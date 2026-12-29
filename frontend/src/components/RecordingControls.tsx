'use client';

import { invoke } from '@tauri-apps/api/core';
import { appDataDir } from '@tauri-apps/api/path';
import { useCallback, useEffect, useState, useRef } from 'react';
import { Play, Pause, Square, Mic, AlertCircle, X } from 'lucide-react';
import { ProcessRequest, SummaryResponse } from '@/types/summary';
import { listen } from '@tauri-apps/api/event';
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import Analytics from '@/lib/analytics';
import { useRouter } from 'next/navigation';
import { relaunch } from '@tauri-apps/plugin-process';
import { openReportProblem } from '@/components/ReportProblemDialog';
import { isMac } from '@/lib/platform';
import { startHelp, type StartFix, type StartHelp } from '@/lib/recordingStartHelp';
import { errorMessage } from '@/lib/errorMessage';
import { toast } from 'sonner';
import { useRecordingState } from '@/contexts/RecordingStateContext';
import type { TranscriptionErrorPayload } from '@/services/transcriptService';

interface RecordingControlsProps {
  isRecording: boolean;
  barHeights: string[];
  onRecordingStop: (callApi?: boolean) => void;
  onRecordingStart: () => void;
  onTranscriptReceived: (summary: SummaryResponse) => void;
  onTranscriptionError?: (message: string) => void;
  onStopInitiated?: () => void; // Called immediately when stop button is clicked
  isRecordingDisabled: boolean;
  isParentProcessing: boolean;
  selectedDevices?: {
    micDevice: string | null;
    systemDevice: string | null;
  };
  meetingName?: string;
  /** Inside the recording bar: no pill of its own. */
  bare?: boolean;
}

export const RecordingControls: React.FC<RecordingControlsProps> = ({
  isRecording,
  barHeights,
  onRecordingStop,
  onRecordingStart,
  onTranscriptReceived,
  onTranscriptionError,
  onStopInitiated,
  isRecordingDisabled,
  isParentProcessing,
  selectedDevices,
  meetingName,
  bare = false,
}) => {
  // Use global recording state context for pause state (syncs with tray operations)
  const recordingState = useRecordingState();
  const isPaused = recordingState.isPaused;
  const isStartingRecording = recordingState.isStartingRecording;

  const [showPlayback, setShowPlayback] = useState(false);
  const [recordingPath, setRecordingPath] = useState<string | null>(null);
  const [transcript, setTranscript] = useState<string>('');
  const [isProcessing, setIsProcessing] = useState(false);
  const [isStarting, setIsStarting] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [isPausing, setIsPausing] = useState(false);
  const [isResuming, setIsResuming] = useState(false);
  const MIN_RECORDING_DURATION = 2000; // 2 seconds minimum recording time
  const [transcriptionErrors, setTranscriptionErrors] = useState(0);
  const [isValidatingModel, setIsValidatingModel] = useState(false);
  const [speechDetected, setSpeechDetected] = useState(false);
  const [deviceError, setDeviceError] = useState<StartHelp | null>(null);
  const router = useRouter();

  const currentTime = 0;
  const duration = 0;
  const isPlaying = false;
  const progress = 0;

  const formatTime = (time: number) => {
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  };

  useEffect(() => {
    const checkTauri = async () => {
      try {
        const result = await invoke('is_recording');
        console.log('Tauri is initialized and ready, is_recording result:', result);
      } catch (error) {
        console.error('Tauri initialization error:', error);
        toast.error("Minuet's recorder didn't start", { description: `${errorMessage(error, 'Unknown error')}. Quit Minuet completely and reopen it.` });
      }
    };
    checkTauri();
  }, []);

  const handleStartRecording = useCallback(async () => {
    if (isStarting || isValidatingModel || isStartingRecording) return;
    console.log('Starting recording...');
    console.log('Selected devices:', selectedDevices);
    console.log('Meeting name:', meetingName);
    console.log('Current isRecording state:', isRecording);

    setShowPlayback(false);
    setTranscript(''); // Clear any previous transcript
    setSpeechDetected(false); // Reset speech detection on new recording
    setDeviceError(null);

    try {
      // Call the validation callback which will:
      // 1. Check if model is ready
      // 2. Show appropriate toast/modal
      // 3. Call backend if valid
      // 4. Update UI state
      await onRecordingStart();
    } catch (error) {
      console.error('Failed to start recording:', error);
      console.error('Error details:', {
        message: error instanceof Error ? error.message : String(error),
        name: error instanceof Error ? error.name : 'Unknown',
        stack: error instanceof Error ? error.stack : undefined
      });

      // Show the real reason with the fixes that can solve it, not a catch-all message.
      const errorMsg = error instanceof Error ? error.message : String(error);
      setDeviceError(startHelp(errorMsg, isMac()));
    }
  }, [onRecordingStart, isStarting, isValidatingModel, selectedDevices, meetingName, isRecording]);

  // Starts from the sidebar, the tray or a meeting card fail outside this component; show their reason here too.
  useEffect(() => {
    const onFailed = (event: Event) => {
      const detail = (event as CustomEvent<string>).detail;
      setDeviceError(startHelp(typeof detail === 'string' ? detail : String(detail), isMac()));
    };
    window.addEventListener('minuet:recording-start-failed', onFailed);
    return () => window.removeEventListener('minuet:recording-start-failed', onFailed);
  }, []);

  const FIX_LABELS: Record<StartFix, string> = {
    license: 'Add license key',
    micPrivacy: isMac() ? 'Open Microphone privacy' : 'Open microphone settings',
    micChoice: 'Choose microphone',
    systemAudioPrivacy: 'Open Screen & System Audio',
    speechModel: 'Open Transcription',
    restart: 'Restart Minuet',
    retry: 'Try again',
    report: 'Report a problem',
  };

  const runFix = (fix: StartFix) => {
    const help = deviceError;
    switch (fix) {
      case 'license':
        router.push('/settings?tab=general');
        break;
      case 'micChoice':
        router.push('/settings?tab=recording');
        break;
      case 'speechModel':
        router.push('/settings?tab=Transcriptionmodels');
        break;
      case 'micPrivacy':
        void invoke('open_system_settings', { preferencePane: 'Privacy_Microphone' }).catch(() => undefined);
        break;
      case 'systemAudioPrivacy':
        void invoke('open_system_settings', { preferencePane: 'Privacy_ScreenCapture' }).catch(() => undefined);
        break;
      case 'restart':
        void relaunch();
        break;
      case 'retry':
        setDeviceError(null);
        void handleStartRecording();
        break;
      case 'report':
        openReportProblem(`Recording wouldn't start. Minuet said: ${help?.reason ?? 'no reason given'}`);
        break;
    }
  };

  const stopRecordingAction = useCallback(async () => {
    console.log('Executing stop recording...');
    try {
      setIsProcessing(true);
      const dataDir = await appDataDir();
      const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
      const savePath = `${dataDir}/recording-${timestamp}.wav`;
      console.log('Saving recording to:', savePath);
      console.log('About to call stop_recording command');
      const result = await invoke('stop_recording', {
        args: {
          save_path: savePath
        }
      });
      console.log('stop_recording command completed successfully:', result);
      setRecordingPath(savePath);
      // setShowPlayback(true);
      setIsProcessing(false);
      // Track successful transcription
      Analytics.trackTranscriptionSuccess();
      onRecordingStop(true);
    } catch (error) {
      console.error('Failed to stop recording:', error);
      if (error instanceof Error) {
        console.error('Error details:', {
          message: error.message,
          name: error.name,
          stack: error.stack,
        });
        if (error.message.includes('No recording in progress')) {
          return;
        }
      } else if (typeof error === 'string' && error.includes('No recording in progress')) {
        return;
      } else if (error && typeof error === 'object' && 'toString' in error) {
        if (error.toString().includes('No recording in progress')) {
          return;
        }
      }
      setIsProcessing(false);
      onRecordingStop(false);
    } finally {
      setIsStopping(false);
    }
  }, [onRecordingStop]);

  const handleStopRecording = useCallback(async () => {
    console.log('handleStopRecording called - isRecording:', isRecording, 'isStarting:', isStarting, 'isStopping:', isStopping, 'isStartingRecording:', isStartingRecording);
    if (!isRecording || isStarting || isStopping || isStartingRecording) {
      console.log('Early return from handleStopRecording due to state check');
      return;
    }

    console.log('Stopping recording...');

    // Notify parent immediately (for UI state updates)
    onStopInitiated?.();

    setIsStopping(true);

    // Immediately trigger the stop action
    await stopRecordingAction();
  }, [isRecording, isStarting, isStopping, isStartingRecording, stopRecordingAction, onStopInitiated]);

  const handlePauseRecording = useCallback(async () => {
    if (!isRecording || isPaused || isPausing) return;

    console.log('Pausing recording...');
    setIsPausing(true);

    try {
      await invoke('pause_recording');
      // isPaused state now managed by RecordingStateContext via events
      console.log('Recording paused successfully');
    } catch (error) {
      console.error('Failed to pause recording:', error);
      toast.error("Couldn't pause the recording", { description: errorMessage(error, 'Unknown error') });
    } finally {
      setIsPausing(false);
    }
  }, [isRecording, isPaused, isPausing]);

  const handleResumeRecording = useCallback(async () => {
    if (!isRecording || !isPaused || isResuming) return;

    console.log('Resuming recording...');
    setIsResuming(true);

    try {
      await invoke('resume_recording');
      // isPaused state now managed by RecordingStateContext via events
      console.log('Recording resumed successfully');
    } catch (error) {
      console.error('Failed to resume recording:', error);
      toast.error("Couldn't resume the recording", { description: errorMessage(error, 'Unknown error') });
    } finally {
      setIsResuming(false);
    }
  }, [isRecording, isPaused, isResuming]);

  useEffect(() => {
    return () => {
      // Cleanup on unmount if needed
    };
  }, []);

  // The page passes new callback functions on every render. Reading them through refs lets the listeners below be
  // set up once: re-subscribing on each render leaked listeners (listen() is async, so cleanup ran before they
  // were recorded), and over a long call thousands piled up, froze the window and repeated every notice.
  const onRecordingStopRef = useRef(onRecordingStop);
  const onTranscriptionErrorRef = useRef(onTranscriptionError);
  onRecordingStopRef.current = onRecordingStop;
  onTranscriptionErrorRef.current = onTranscriptionError;

  useEffect(() => {
    let cancelled = false;
    const unsubscribes: (() => void)[] = [];
    const keep = (unsubscribe: () => void) => {
      if (cancelled) unsubscribe();
      else unsubscribes.push(unsubscribe);
    };

    const setupListeners = async () => {
      try {
        // Transcript error listener - handles both regular and actionable errors
        keep(await listen('transcript-error', (event) => {
          console.log('transcript-error event received:', event);
          console.error('Transcription error received:', event.payload);
          const errorMessage = event.payload as string;

          Analytics.trackTranscriptionError(errorMessage);
          console.log('Tracked transcription error:', errorMessage);

          setTranscriptionErrors(prev => {
            const newCount = prev + 1;
            console.log('Transcription error count incremented:', newCount);
            return newCount;
          });
          setIsProcessing(false);
          console.log('Calling onRecordingStop(false) due to transcript error');
          onRecordingStopRef.current(false);
          onTranscriptionErrorRef.current?.(errorMessage);
        }));

        // The live cloud transcript moved to this computer (offline, daily limit): say so once, keep recording.
        keep(await listen<{ title: string; message: string }>('transcription-notice', (event) => {
          toast.info(event.payload.title, { id: 'transcription-notice', description: event.payload.message, duration: 10000 });
        }));

        // Transcription error listener - handles structured error objects with actionable flag
        keep(await listen<TranscriptionErrorPayload>('transcription-error', (event) => {
          console.log('transcription-error event received:', event);
          console.error('Transcription error received:', event.payload);

          const errorMessage = event.payload.userMessage || event.payload.error;

          Analytics.trackTranscriptionError(errorMessage);
          console.log('Tracked transcription error:', errorMessage);

          setTranscriptionErrors(prev => {
            const newCount = prev + 1;
            console.log('Transcription error count incremented:', newCount);
            return newCount;
          });
          setIsProcessing(false);

          if (event.payload.phase === 'active') {
            console.log('Calling onRecordingStop(false) due to active transcription error');
            onRecordingStopRef.current(false);
          }

          // For actionable errors (like model loading failures), the main page will handle showing the model selector
          // For regular errors, they are handled by useModalState global listener which shows a toast
        }));

        // Pause/Resume events are now handled by RecordingStateContext
        // No need for duplicate listeners here

        // Speech detected listener - for UX feedback when VAD detects speech
        keep(await listen('speech-detected', () => {
          setSpeechDetected(true);
        }));
      } catch (error) {
        console.error('Failed to set up recording event listeners:', error);
      }
    };

    setupListeners();

    return () => {
      cancelled = true;
      unsubscribes.forEach(unsubscribe => unsubscribe());
    };
  }, []);

  return (
    <TooltipProvider>
      <div className="flex flex-col space-y-2">
        <div className={`flex items-center space-x-2 text-[#EEECE4] ${bare ? 'h-11' : 'bg-night rounded-full shadow-[0_12px_32px_rgba(30,42,33,0.28)] px-3 py-2'}`}>
          {isProcessing && !isParentProcessing ? (
            <div className="flex items-center space-x-2">
              <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-honey"></div>
              <span className="text-sm text-[#C7CCBF]">Processing recording...</span>
            </div>
          ) : (
            <>
              {showPlayback ? (
                <>
                  <button
                    onClick={handleStartRecording}
                    aria-label="Start recording"
                    className="w-10 h-10 flex items-center justify-center bg-honey rounded-full text-ink hover:bg-[#F6D688] transition-colors"
                  >
                    <Mic size={16} />
                  </button>

                  <div className="w-px h-6 bg-white/20 mx-1" />

                  <div className="flex items-center space-x-1 mx-2">
                    <div className="text-sm text-[#C7CCBF] min-w-[40px] tabular-nums">
                      {formatTime(currentTime)}
                    </div>
                    <div
                      className="relative w-24 h-1 bg-white/20 rounded-full"
                    >
                      <div
                        className="absolute h-full bg-honey rounded-full"
                        style={{ width: `${progress}%` }}
                      />
                    </div>
                    <div className="text-sm text-[#C7CCBF] min-w-[40px] tabular-nums">
                      {formatTime(duration)}
                    </div>
                  </div>

                  <button
                    className="w-10 h-10 flex items-center justify-center bg-white/10 rounded-full text-white/40 cursor-not-allowed"
                    disabled
                  >
                    <Play size={16} />
                  </button>
                </>
              ) : (
                <>
                  {!isRecording ? (
                    // Start recording button
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          onClick={() => {
                            Analytics.trackButtonClick('start_recording', 'recording_controls');
                            handleStartRecording();
                          }}
                          disabled={isStarting || isProcessing || isRecordingDisabled || isValidatingModel || isStartingRecording}
                          aria-label="Start recording"
                          className={`w-11 h-11 flex items-center justify-center ${isStarting || isProcessing || isValidatingModel || isStartingRecording ? 'bg-gray-500 text-white' : 'bg-honey text-ink hover:bg-[#F6D688]'
                            } rounded-full transition-colors relative`}
                        >
                          {isValidatingModel || isStartingRecording ? (
                            <div className="animate-spin rounded-full h-5 w-5 border-b-2 border-ink"></div>
                          ) : (
                            <Mic size={19} />
                          )}
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>
                        <p>Start recording</p>
                      </TooltipContent>
                    </Tooltip>
                  ) : (
                    // Recording controls (pause/resume + stop)
                    <>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            onClick={() => {
                              if (isPaused) {
                                Analytics.trackButtonClick('resume_recording', 'recording_controls');
                                handleResumeRecording();
                              } else {
                                Analytics.trackButtonClick('pause_recording', 'recording_controls');
                                handlePauseRecording();
                              }
                            }}
                            disabled={isPausing || isResuming || isStopping}
                            className={`w-10 h-10 flex items-center justify-center ${isPausing || isResuming || isStopping
                              ? 'border border-white/20 text-white/40'
                              : 'border border-white/30 text-white hover:bg-white/10'
                              } rounded-full transition-colors relative`}
                            aria-label={isPaused ? 'Resume recording' : 'Pause recording'}
                          >
                            {isPaused ? <Play size={16} /> : <Pause size={16} />}
                            {(isPausing || isResuming) && (
                              <div className="absolute -top-8 whitespace-nowrap rounded bg-night px-1.5 py-0.5 text-[#EEECE4] font-medium text-xs">
                                {isPausing ? 'Pausing...' : 'Resuming...'}
                              </div>
                            )}
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>
                          <p>{isPaused ? 'Resume recording' : 'Pause recording'}</p>
                        </TooltipContent>
                      </Tooltip>

                      <Tooltip>
                        <TooltipTrigger asChild>
                          <button
                            onClick={() => {
                              Analytics.trackButtonClick('stop_recording', 'recording_controls');
                              handleStopRecording();
                            }}
                            disabled={isStopping || isPausing || isResuming || isStartingRecording}
                            aria-label="Stop recording"
                            className={`w-10 h-10 flex items-center justify-center ${isStopping || isPausing || isResuming || isStartingRecording ? 'bg-gray-500' : 'bg-[#D9483B] hover:bg-[#C23B2F]'
                              } ml-2 rounded-full text-white transition-colors relative`}
                          >
                            <Square size={16} />
                            {isStopping && (
                              <div className="absolute -top-8 whitespace-nowrap rounded bg-night px-1.5 py-0.5 text-[#EEECE4] font-medium text-xs">
                                Stopping...
                              </div>
                            )}
                          </button>
                        </TooltipTrigger>
                        <TooltipContent>
                          <p>Stop and save (you can keep recording after)</p>
                        </TooltipContent>
                      </Tooltip>
                    </>
                  )}

                  <div className="flex items-center space-x-1 mx-4">
                    {barHeights.map((height, index) => (
                      <div
                        key={index}
                        className={`w-[3px] rounded-full transition-all duration-200 ${isPaused ? 'bg-gray-400' : 'bg-honey'
                          }`}
                        style={{
                          height: isRecording && !isPaused ? height : '4px',
                          opacity: isPaused ? 0.6 : 1,
                        }}
                      />
                    ))}
                  </div>
                </>
              )}
            </>
          )}
        </div>

        {/* Show validation status only */}
        {isValidatingModel && (
          <div className="text-xs text-gray-600 text-center mt-2">
            Validating speech recognition...
          </div>
        )}

        {/* Device error alert */}
        {deviceError && (
          <Alert variant="destructive" className="mt-4 border-red-300 bg-red-50 shadow-[0_8px_24px_rgba(30,42,33,0.14)] dark:border-[#8A3A33] dark:bg-[#2B1B19]">
            <AlertCircle className="h-5 w-5 text-red-600 dark:text-[#F2A39A]" />
            <button
              onClick={() => setDeviceError(null)}
              className="absolute right-3 top-3 text-red-600 hover:text-red-800 transition-colors dark:text-[#F2A39A] dark:hover:text-white"
              aria-label="Close alert"
            >
              <X className="h-4 w-4" />
            </button>
            <AlertTitle className="text-red-800 font-semibold mb-2 dark:text-[#F2A39A]">
              {deviceError.title}
            </AlertTitle>
            <AlertDescription className="text-red-700 dark:text-[#F5C4BE]">
              <p>{deviceError.message}</p>
              {deviceError.showReason && (
                <p className="mt-2 break-words text-[12px] text-red-700/80 dark:text-[#F5C4BE]/80">What Minuet got: {deviceError.reason}</p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                {deviceError.fixes.map((fix, i) => (
                  <button
                    key={fix}
                    type="button"
                    onClick={() => runFix(fix)}
                    className={i === 0
                      ? 'rounded-full bg-[#B3362B] px-3 py-1.5 text-[13px] font-semibold text-[#ffffff] hover:bg-[#9A2E25]'
                      : 'rounded-full border border-red-300 bg-white px-3 py-1.5 text-[13px] font-semibold text-red-800 hover:bg-red-100 dark:border-[#8A3A33] dark:bg-transparent dark:text-[#F5C4BE] dark:hover:bg-[#3A2421]'}
                  >
                    {FIX_LABELS[fix]}
                  </button>
                ))}
              </div>
            </AlertDescription>
          </Alert>
        )}

        {/* {showPlayback && recordingPath && (
        <div className="text-sm text-gray-600 px-4">
          Recording saved to: {recordingPath}
        </div>
      )} */}
      </div>
    </TooltipProvider>
  );
};