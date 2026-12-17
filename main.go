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
		Title:            "KireiUSB",
		Width:            480,
		Height:           660,
		MinWidth:         460,
		MinHeight:        640,
		DisableResize:    true,
		Frameless:        true,
		BackgroundColour: &options.RGBA{R: 16, G: 18, B: 22, A: 255},
		AssetServer:      &assetserver.Options{Assets: assets},
		OnStartup:        app.startup,
		OnShutdown:       app.shutdown,
		Bind:             []interface{}{app},
		Windows:          &windows.Options{WebviewIsTransparent: false, WindowIsTranslucent: false},
		Mac:              &mac.Options{WebviewIsTransparent: false, WindowIsTranslucent: false},
		Linux:            &linux.Options{WindowIsTranslucent: false},
	})
	if err != nil {
		log.Fatal(err)
	}
}
