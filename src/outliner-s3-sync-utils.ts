/**
 * outliner-s3-sync-utils.ts — vscode 不依存の pure 関数群
 *
 * 左サイドパネル sync (notes-s3-sync.ts / s3-per-file-sync.ts) が使う pure 関数群。
 * Playwright Node.js 環境で unit test 可能。
 */

/** 設定 fractal.aws*（キーが空なら AWS CLI と同じ認証。src/shared/aws-settings.ts） */
export interface AwsCredentials {
    accessKeyId: string;
    secretAccessKey: string;
    region: string;
}

/**
 * AWS CLI に渡す env vars 構築 (旧 CLI 経路の名残。SDK v3 では使わない)
 */
export function getAwsEnv(creds: AwsCredentials): NodeJS.ProcessEnv {
    return {
        ...process.env,
        AWS_ACCESS_KEY_ID: creds.accessKeyId,
        AWS_SECRET_ACCESS_KEY: creds.secretAccessKey,
        AWS_DEFAULT_REGION: creds.region,
    };
}

/**
 * ファイルの size + mtime 情報と、sync 方向の判定ロジック (true newer-wins、tolerance window 付き)。S3 と Google Drive で共通の
 * sync-newer-wins.ts へ移した（spec 20261214-0000-gdrive-sync D5）— 今までの import のために同じものをここからも出す
 */
export { type FileInfo, decideSyncDirection } from './sync-newer-wins';

/**
 * S3 Bucket Path をパース
 *
 * "my-bucket/notes/path"  → { bucket: "my-bucket", prefix: "notes/path/" }
 * "my-bucket"             → { bucket: "my-bucket", prefix: "" }
 * "s3://my-bucket/notes/" → { bucket: "my-bucket", prefix: "notes/" }
 */
export function parseBucketPath(bucketPath: string): { bucket: string; prefix: string } {
    const cleaned = bucketPath.trim().replace(/^s3:\/\//, '').replace(/\/+$/, '');
    const slashIdx = cleaned.indexOf('/');
    if (slashIdx === -1) {
        return { bucket: cleaned, prefix: '' };
    }
    return {
        bucket: cleaned.substring(0, slashIdx),
        prefix: cleaned.substring(slashIdx + 1) + '/',
    };
}
