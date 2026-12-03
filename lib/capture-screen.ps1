$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type -Namespace Pet -Name Display -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool SetProcessDPIAware();'
[void][Pet.Display]::SetProcessDPIAware()

$bounds = [Windows.Forms.Screen]::FromPoint([Windows.Forms.Cursor]::Position).Bounds
$bitmap = [Drawing.Bitmap]::new($bounds.Width, $bounds.Height)
try {
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    try {
        $graphics.CopyFromScreen($bounds.Location, [Drawing.Point]::Empty, $bounds.Size)
    } finally {
        $graphics.Dispose()
    }
    $width = [Math]::Min(1600, $bitmap.Width)
    $height = [Math]::Max(1, [int]($bitmap.Height * $width / $bitmap.Width))
    $resized = [Drawing.Bitmap]::new($bitmap, $width, $height)
    try {
        $folder = [IO.Directory]::CreateDirectory([IO.Path]::Combine([IO.Path]::GetTempPath(), 'better-dsh-pet'))
        $file = [IO.Path]::Combine($folder.FullName, 'look-' + [Guid]::NewGuid().ToString('N') + '.jpg')
        $resized.Save($file, [Drawing.Imaging.ImageFormat]::Jpeg)
        @{ ok = $true; path = $file } | ConvertTo-Json -Compress
    } finally {
        $resized.Dispose()
    }
} finally {
    $bitmap.Dispose()
}
