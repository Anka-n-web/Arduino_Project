import { google } from 'googleapis';

// Service account credentials from environment variables
const SCOPES = ['https://www.googleapis.com/auth/drive.file'];

/**
 * Initializes a Google Drive client using a service account.
 * The service account must have access to the target Drive folder.
 */
function getDriveClient() {
  const auth = new google.auth.GoogleAuth({
    credentials: {
      client_email: process.env.GOOGLE_CLIENT_EMAIL,
      private_key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'),
    },
    scopes: SCOPES,
  });
  
  return google.drive({ version: 'v3', auth });
}

export default async function handler(req, res) {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { fileName, mimeType } = req.body;
    
    if (!fileName) {
      return res.status(400).json({ error: 'fileName is required' });
    }

    const TARGET_FOLDER_ID = process.env.GDRIVE_FOLDER_ID;
    const timestamp = Date.now();
    const safeName = fileName.replace(/[^a-zA-Z0-9._\-\u4e00-\u9fff\/]/g, '_');
    const finalName = timestamp + '_' + safeName.substring(safeName.lastIndexOf('/') + 1);

    const drive = getDriveClient();

    // Step 1: Create file metadata and get a resumable upload URL
    // We use the multipart upload to first create the metadata, then stream the file
    const fileMetadata = {
      name: finalName,
      parents: [TARGET_FOLDER_ID],
    };

    // Use the resumable upload approach
    const response = await drive.files.create(
      {
        requestBody: fileMetadata,
        media: {
          mimeType: mimeType || 'application/octet-stream',
          body: '', // empty body — we just want the resumable URL
        },
        fields: 'id',
      },
      {
        // We override the request to get the raw response with the Location header
        headers: {
          'X-Upload-Content-Type': mimeType || 'application/octet-stream',
          'X-Upload-Content-Length': req.body?.fileSize?.toString() || '*',
        },
      }
    );

    // Actually, the googleapis library abstracts away the raw resumable URL.
    // Let's use a direct REST API call instead for the resumable session URL.

    // Alternative: Get an access token and make the HTTP request ourselves
    const auth = new google.auth.GoogleAuth({
      credentials: {
        client_email: process.env.GOOGLE_CLIENT_EMAIL,
        private_key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n'),
      },
      scopes: SCOPES,
    });

    const accessToken = await auth.getAccessToken();
    const token = accessToken.token ? accessToken.token : accessToken;

    // Make a direct REST call to initiate a resumable upload
    const metadata = JSON.stringify({
      name: finalName,
      parents: [TARGET_FOLDER_ID],
    });

    const initResponse = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable',
      {
        method: 'POST',
        headers: {
          'Authorization': 'Bearer ' + token,
          'Content-Type': 'application/json',
          'X-Upload-Content-Type': mimeType || 'application/octet-stream',
          'X-Upload-Content-Length': req.body?.fileSize?.toString() || '*',
        },
        body: metadata,
      }
    );

    if (!initResponse.ok) {
      const errText = await initResponse.text();
      console.error('Drive API init error:', initResponse.status, errText);
      return res.status(500).json({
        error: 'Failed to initialize upload',
        detail: initResponse.statusText,
      });
    }

    // The resumable session URI is in the Location header
    const uploadUrl = initResponse.headers.get('Location');

    return res.status(200).json({
      uploadUrl: uploadUrl,
      fileName: finalName,
    });

  } catch (error) {
    console.error('Error:', error);
    return res.status(500).json({ error: error.message || 'Internal server error' });
  }
}

export const config = {
  api: {
    bodyParser: {
      sizeLimit: '1mb',
    },
  },
};