package main

import (
    "embed"
    "log"

    "github.com/wailsapp/wails/v2"
    "github.com/wailsapp/wails/v2/pkg/options"
    "github.com/wailsapp/wails/v2/pkg/options/assetserver"
    "github.com/wailsapp/wails/v2/pkg/options/linux"
    "github.com/wailsapp/wails/v2/pkg/options/mac"
    "github.com/wailsapp/wails/v2/pkg/options/windows"
)

//go:embed all:frontend/dist
var assets embed.FS

func main() {
    app := NewApp()

    err := wails.Run(&options.App{
        Title:            "KireiUSB — Stage 1 Formatter",
        Width:            1280,
        Height:           860,
        MinWidth:         1060,
        MinHeight:        720,
        Frameless:        true,
        BackgroundColour: &options.RGBA{R: 7, G: 9, B: 15, A: 255},
        AssetServer:      &assetserver.Options{Assets: assets},
        OnStartup:        app.startup,
        OnShutdown:       app.shutdown,
        Bind:             []interface{}{app},
        Windows: &windows.Options{WebviewIsTransparent: false, WindowIsTranslucent: false},
        Mac:   &mac.Options{WebviewIsTransparent: false, WindowIsTranslucent: false},
        Linux: &linux.Options{WindowIsTranslucent: false},
    })
    if err != nil {
        log.Fatal(err)
    }
}