//! Reads the text on a screen picture with the operating system's own OCR: Windows.Media.Ocr on Windows,
//! the Vision framework on a Mac. Both run on this computer; nothing is uploaded.

/// Text found in a JPEG, lines joined with newlines. Err when the system can't read text here.
#[cfg(target_os = "windows")]
pub fn read_text(jpeg: &[u8]) -> Result<String, String> {
    use windows::Graphics::Imaging::{BitmapAlphaMode, BitmapPixelFormat, SoftwareBitmap};
    use windows::Media::Ocr::OcrEngine;
    use windows::Storage::Streams::DataWriter;

    let decoded = image::load_from_memory(jpeg).map_err(|e| format!("Couldn't open the picture: {e}"))?;
    let max = OcrEngine::MaxImageDimension().unwrap_or(2600).max(1);
    let decoded = if decoded.width() > max || decoded.height() > max {
        decoded.resize(max, max, image::imageops::FilterType::Triangle)
    } else {
        decoded
    };
    let rgba = decoded.to_rgba8();
    let (width, height) = rgba.dimensions();
    let mut bgra = rgba.into_raw();
    for px in bgra.chunks_exact_mut(4) {
        px.swap(0, 2);
    }
    let run = || -> windows::core::Result<String> {
        let writer = DataWriter::new()?;
        writer.WriteBytes(&bgra)?;
        let buffer = writer.DetachBuffer()?;
        let bitmap = SoftwareBitmap::CreateCopyWithAlphaFromBuffer(
            &buffer,
            BitmapPixelFormat::Bgra8,
            width as i32,
            height as i32,
            BitmapAlphaMode::Premultiplied,
        )?;
        let engine = OcrEngine::TryCreateFromUserProfileLanguages()?;
        let result = engine.RecognizeAsync(&bitmap)?.get()?;
        let mut lines = Vec::new();
        for line in result.Lines()? {
            lines.push(line.Text()?.to_string());
        }
        Ok(lines.join("\n"))
    };
    run().map_err(|e| format!("Windows couldn't read the text: {e}"))
}

#[cfg(target_os = "macos")]
pub fn read_text(jpeg: &[u8]) -> Result<String, String> {
    use objc2::AllocAnyThread;
    use objc2_foundation::{NSArray, NSData, NSDictionary};
    use objc2_vision::{VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel};

    objc2::rc::autoreleasepool(|_| {
        let data = NSData::with_bytes(jpeg);
        let handler = VNImageRequestHandler::initWithData_options(VNImageRequestHandler::alloc(), &data, &NSDictionary::new());
        let request = VNRecognizeTextRequest::new();
        request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
        request.setUsesLanguageCorrection(true);
        let as_request: &VNRequest = &request;
        let requests = NSArray::from_slice(&[as_request]);
        handler
            .performRequests_error(&requests)
            .map_err(|e| format!("The Mac couldn't read the text: {}", e.localizedDescription()))?;
        let mut lines = Vec::new();
        if let Some(results) = request.results() {
            for observation in results.iter() {
                if let Some(best) = observation.topCandidates(1).firstObject() {
                    lines.push(best.string().to_string());
                }
            }
        }
        Ok(lines.join("\n"))
    })
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
pub fn read_text(_jpeg: &[u8]) -> Result<String, String> {
    Err("Reading slide text works on Windows and Mac.".into())
}
